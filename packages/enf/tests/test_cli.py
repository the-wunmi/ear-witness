import base64
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from conftest import png_size, write_wav

from ear_witness_enf import synth
from ear_witness_enf.cli import main


def run_cli(*args: str) -> tuple[int, dict, str]:
    proc = subprocess.run(
        [sys.executable, "-m", "ear_witness_enf.cli", *args], capture_output=True, text=True, timeout=300
    )
    lines = proc.stdout.strip().splitlines()
    assert len(lines) == 1, f"stdout must hold exactly one JSON document: {proc.stdout!r}"
    return proc.returncode, json.loads(lines[0]), proc.stderr


@pytest.fixture(scope="module")
def hum_wav(tmp_path_factory) -> Path:
    s = synth.spliced(120, 61.3, 50, seed=3, phase_jump=2.0, freq_step_hz=0.02)
    # Recorded at 8 kHz like a phone memo; the engine decimates internally.
    up = np.interp(np.arange(120 * 8000) / 8000, np.arange(len(s.samples)) / 1000, s.samples)
    return write_wav(tmp_path_factory.mktemp("wav") / "memo.wav", up, 8000)


def test_analyze_output_matches_contract(hum_wav, tmp_path, validate):
    code, doc, _ = run_cli("analyze", str(hum_wav), "--out", str(tmp_path))
    assert code == 0
    validate(doc, "AnalyzeResult")
    assert doc["input"] == {"file": "memo.wav", "sampleRate": 8000, "durationSec": 120.0, "samples": 960000}
    assert doc["grid"]["nominalHz"] == 50
    assert [c["nominalHz"] for c in doc["grid"]["candidates"]] == [50, 60]
    assert doc["enf"]["detected"] is True
    assert len(doc["enf"]["timesSec"]) == len(doc["enf"]["freqHz"]) == len(doc["enf"]["snrDb"])
    assert doc["edits"]["status"] == "suspected_edits"
    band = doc["humBand"]
    assert band["centerHz"] == 50 and band["cols"] == len(doc["enf"]["timesSec"])
    assert len(base64.b64decode(band["data"])) == band["rows"] * band["cols"]
    assert doc["edits"]["largestPhaseStep"]["zScore"] > doc["thresholds"]["phaseZ"]
    assert abs(doc["edits"]["discontinuities"][0]["timeSec"] - 61.3) <= 0.5
    assert doc["match"] == {
        "status": "not_applicable",
        "reason": "not_requested",
        "nominalHz": 50,
        "searched": [],
        "candidates": [],
        "overlay": None,
        "segments": [],
    }
    assert json.loads((tmp_path / "analysis.json").read_text()) == doc
    kinds = {a["kind"]: a for a in doc["artifacts"]}
    assert set(kinds) == {"spectrogram", "enf_curve"}
    for art in kinds.values():
        assert png_size(tmp_path / art["file"]) == (art["width"], art["height"])


def test_analyze_with_refs_then_match_command(reference_series, refs_dir, tmp_path, validate):
    wav = write_wav(
        tmp_path / "clip.wav", synth.from_reference(reference_series, 1.0, 90_000, 300, seed=2).samples, 1000
    )
    code, doc, _ = run_cli("analyze", str(wav), "--out", str(tmp_path / "a"), "--refs", str(refs_dir))
    assert code == 0
    validate(doc, "AnalyzeResult")
    assert doc["match"]["status"] == "matched"
    assert doc["match"]["candidates"][0]["startUtc"].startswith("2026-11-21T01:00:0")
    assert "match_overlay" in {a["kind"] for a in doc["artifacts"]}

    code, _, _ = run_cli("analyze", str(wav), "--out", str(tmp_path / "b"))
    assert code == 0
    code, m, _ = run_cli(
        "match",
        str(tmp_path / "b" / "analysis.json"),
        "--refs",
        str(refs_dir),
        "--out",
        str(tmp_path / "b"),
        "--from",
        "2026-11-21T00:00:00Z",
        "--to",
        "2026-11-21T03:00:00Z",
    )
    assert code == 0
    validate(m, "MatchCommandResult")
    assert m["match"]["status"] == "matched"
    assert m["match"]["candidates"][0]["startUtc"] == doc["match"]["candidates"][0]["startUtc"]
    assert m["match"]["candidates"][0]["alignSec"] == doc["enf"]["timesSec"][0]
    assert m["match"]["searched"][0]["periodSec"] == 1.0
    assert json.loads((tmp_path / "b" / "match.json").read_text()) == m
    art = m["artifacts"][0]
    assert png_size(tmp_path / "b" / art["file"]) == (art["width"], art["height"])


def test_no_enf_output_matches_contract(tmp_path, refs_dir, validate):
    wav = write_wav(tmp_path / "noise.wav", synth.noise_only(60, seed=1).samples, 1000)
    code, doc, _ = run_cli("analyze", str(wav), "--out", str(tmp_path), "--refs", str(refs_dir))
    assert code == 0
    validate(doc, "AnalyzeResult")
    assert doc["grid"]["nominalHz"] is None
    assert doc["enf"]["detected"] is False and doc["enf"]["noEnfReason"] == "no_hum"
    assert doc["enf"]["stats"] is None
    assert doc["quality"]["rating"] == "none"
    assert doc["edits"] == {
        "status": "not_assessed",
        "discontinuities": [],
        "segments": [],
        "largestPhaseStep": None,
    }
    assert doc["humBand"] is None
    assert doc["thresholds"]["phaseZ"] == 10.0
    assert (doc["match"]["status"], doc["match"]["reason"]) == ("not_applicable", "grid_unknown")
    for art in doc["artifacts"]:
        assert png_size(tmp_path / art["file"]) == (art["width"], art["height"])


def test_low_snr_output_matches_contract(tmp_path, validate):
    s = synth.recording(90, 60, seed=2, amplitude=0.004, noise=0.05)
    code, doc, _ = run_cli(
        "analyze", str(write_wav(tmp_path / "weak.wav", s.samples, 1000)), "--out", str(tmp_path)
    )
    assert code == 0
    validate(doc, "AnalyzeResult")
    if not doc["enf"]["detected"]:
        assert all(v is None for v in doc["enf"]["freqHz"])


def test_output_is_deterministic(hum_wav, tmp_path):
    _, a, _ = run_cli("analyze", str(hum_wav), "--out", str(tmp_path / "1"))
    _, b, _ = run_cli("analyze", str(hum_wav), "--out", str(tmp_path / "2"))
    a.pop("timingMs")
    b.pop("timingMs")
    assert a == b


@pytest.mark.parametrize(
    ("make", "code_name"),
    [
        (lambda p: p / "missing.wav", "bad_input"),
        (lambda p: (p / "text.wav").write_text("not audio") and p / "text.wav", "unsupported_audio"),
        (lambda p: write_wav(p / "short.wav", np.random.default_rng(0).normal(size=1500), 1000), "too_short"),
        (
            lambda p: write_wav(p / "slow.wav", np.random.default_rng(0).normal(size=3000), 300),
            "unsupported_audio",
        ),
    ],
)
def test_bad_input_exits_2_with_engine_error(tmp_path, validate, make, code_name):
    code, doc, stderr = run_cli("analyze", str(make(tmp_path)), "--out", str(tmp_path / "o"))
    assert code == 2
    validate(doc, "EngineError")
    assert doc["error"]["code"] == code_name
    assert stderr


@pytest.mark.parametrize(
    "args",
    [
        ["analyze"],
        ["frobnicate"],
        ["analyze", "x.wav", "--out", "o", "--grid", "55"],
        ["analyze", "x.wav", "--out", "o", "--from", "yesterday"],
        ["analyze", "x.wav", "--out", "o", "--from", "2026-11-21T00:00:00Z"],
        [
            "match",
            "a.json",
            "--refs",
            "r",
            "--out",
            "o",
            "--from",
            "2026-11-22T00:00:00Z",
            "--to",
            "2026-11-21T00:00:00Z",
        ],
    ],
)
def test_bad_arguments_exit_2(tmp_path, validate, args):
    code, doc, _ = run_cli(*args)
    assert code == 2
    validate(doc, "EngineError")
    assert doc["error"]["code"] == "bad_input"


def test_match_rejects_non_analysis_file(tmp_path, validate):
    bogus = tmp_path / "x.json"
    bogus.write_text('{"kind": "something"}')
    code, doc, _ = run_cli("match", str(bogus), "--refs", str(tmp_path), "--out", str(tmp_path))
    assert code == 2
    validate(doc, "EngineError")


def test_refs_path_that_is_a_file(hum_wav, tmp_path, validate):
    not_dir = tmp_path / "refs"
    not_dir.write_text("")
    code, doc, _ = run_cli("analyze", str(hum_wav), "--out", str(tmp_path), "--refs", str(not_dir))
    assert code == 2
    validate(doc, "EngineError")
    assert doc["error"]["code"] == "refs_invalid"


def test_selftest_and_version(validate, capsys):
    assert main(["selftest"]) == 0
    doc = json.loads(capsys.readouterr().out)
    validate(doc, "SelftestResult")
    assert doc["ok"] and all(c["ok"] for c in doc["checks"])
    assert main(["version"]) == 0
    assert json.loads(capsys.readouterr().out) == {"version": "0.1.0"}
