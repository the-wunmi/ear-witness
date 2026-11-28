from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


def run(*args: str, env_refs: Path) -> tuple[int, dict, str]:
    proc = subprocess.run(
        [sys.executable, "-m", "grid_refs.cli", "--refs-dir", str(env_refs), *args],
        capture_output=True,
        text=True,
        timeout=120,
    )
    return proc.returncode, json.loads(proc.stdout), proc.stderr


def test_cli_install_sample_then_list(tmp_path: Path, validate):
    code, out, _ = run("install-sample", env_refs=tmp_path / "refs")
    assert code == 0
    validate("RefsIngestResult", out)
    code, out, _ = run("list", env_refs=tmp_path / "refs")
    assert code == 0
    validate("RefsListResult", out)
    assert {s["source"] for s in out["sources"]} == {"gb_neso", "fingrid"}
    assert (tmp_path / "cache" / "gridrefs" / "gb_neso" / "ingest.lock").exists()


def test_cli_errors_are_engine_errors_with_exit_codes(tmp_path: Path, validate):
    code, out, _ = run("ingest", "nope", "--from", "2026-10-01", "--to", "2026-10-02", env_refs=tmp_path)
    assert code == 2
    validate("EngineError", out)
    assert out["error"]["code"] == "bad_input"
    code, out, _ = run("ingest", "gb_neso", "--from", "2026-13-01", "--to", "2026-10-02", env_refs=tmp_path)
    assert code == 2 and out["kind"] == "error"
    code, out, _ = run("sync", "--lookback-days", "0", env_refs=tmp_path)
    assert code == 2 and "lookback" in out["error"]["message"]
