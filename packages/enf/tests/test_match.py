from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest
from conftest import REF_DAY0, write_refs

from ear_witness_enf import synth
from ear_witness_enf.analyze import analyze_signal, run_match
from ear_witness_enf.matcher import masked_ncc


def trace_of(s: synth.Synthetic):
    a = analyze_signal(s.samples, s.rate, len(s.samples) / s.rate)
    assert a.detected
    return a


def match(a, refs_dir, time_from=None, time_to=None):
    t = a.track
    cuts = [(s, e) for s, e, _ in a.edits.segments] if a.edits is not None else []
    return run_match(
        t.times_sec, t.freq_hz, t.frame_sec, a.detected, a.grid.nominal_hz, refs_dir, time_from, time_to, cuts
    )


def joined(reference_series, pieces: list[tuple[int, int]], seed: int = 0) -> synth.Synthetic:
    """Concatenate recordings of several reference stretches (start index, seconds)."""
    parts = [
        synth.from_reference(reference_series, 1.0, start, dur, seed=seed + i)
        for i, (start, dur) in enumerate(pieces)
    ]
    return synth.Synthetic(
        np.concatenate([p.samples for p in parts]), parts[0].rate, np.concatenate([p.enf_hz for p in parts])
    )


@pytest.mark.parametrize(("start_index", "seed"), [(86400 + 5 * 3600 + 1234, 3), (40_000, 4), (150_321, 5)])
def test_clip_cut_from_reference_is_matched_to_the_second(reference_series, refs_dir, start_index, seed):
    s = synth.from_reference(reference_series, 1.0, start_index, 300, seed=seed)
    a = trace_of(s)
    m = match(a, refs_dir)
    assert m.status == "matched" and m.reason is None
    best = m.candidates[0]
    # The candidate time is aligned with the recording's first frame centre.
    expected = REF_DAY0 + timedelta(seconds=start_index + float(a.track.times_sec[0]))
    assert abs((best.start_utc - expected).total_seconds()) <= 1.0
    assert best.correlation > 0.95
    assert best.rmse_hz < 0.005
    assert best.z >= 5
    assert best.confidence >= 0.5
    assert m.searched[0].offsets > 170_000
    for other in m.candidates[1:]:
        assert abs((other.start_utc - best.start_utc).total_seconds()) >= 300
        assert other.confidence < best.confidence
    overlay = m.overlay
    assert overlay is not None and overlay.rank == 1
    assert len(overlay.offsets_sec) == len(overlay.enf_hz) == len(overlay.ref_hz)


def test_clip_from_elsewhere_is_inconclusive(refs_dir):
    a = trace_of(synth.recording(300, 50, seed=123))
    m = match(a, refs_dir)
    assert m.status == "inconclusive"
    assert m.reason == "weak_peak"
    assert m.candidates and m.candidates[0].confidence < 0.5


def test_time_hint_restricts_the_search(reference_series, refs_dir):
    start_index = 86400 + 12 * 3600
    a = trace_of(synth.from_reference(reference_series, 1.0, start_index, 300, seed=6))
    truth = REF_DAY0 + timedelta(seconds=start_index)
    m = match(a, refs_dir, truth - timedelta(hours=1), truth + timedelta(hours=1))
    assert m.status == "matched"
    assert m.searched[0].offsets <= 2 * 3600 + 1
    for c in m.candidates:
        assert truth - timedelta(hours=1) <= c.start_utc
        assert c.end_utc <= truth + timedelta(hours=1, seconds=1)
    wrong = match(a, refs_dir, truth - timedelta(hours=6), truth - timedelta(hours=3))
    assert wrong.status == "inconclusive"


def test_time_hint_shorter_than_clip_searches_nothing(reference_series, refs_dir):
    start_index = 86400 + 6 * 3600
    a = trace_of(synth.from_reference(reference_series, 1.0, start_index, 300, seed=11))
    truth = REF_DAY0 + timedelta(seconds=start_index)
    m = match(a, refs_dir, truth, truth + timedelta(minutes=2))
    assert (m.status, m.reason) == ("no_reference", "no_reference_in_range")


def test_time_hint_outside_coverage(reference_series, refs_dir):
    a = trace_of(synth.from_reference(reference_series, 1.0, 10_000, 200, seed=7))
    m = match(a, refs_dir, datetime(2025, 1, 1, tzinfo=UTC), datetime(2025, 1, 2, tzinfo=UTC))
    assert (m.status, m.reason) == ("no_reference", "no_reference_in_range")


def test_other_grid_has_no_reference(refs_dir):
    a = trace_of(synth.recording(200, 60, seed=8))
    m = match(a, refs_dir)
    assert (m.status, m.reason, m.nominal_hz) == ("no_reference", "no_reference_for_grid", 60)


def test_missing_reference_directory(tmp_path):
    a = trace_of(synth.recording(200, 50, seed=9))
    m = match(a, tmp_path / "absent")
    assert (m.status, m.reason) == ("no_reference", "no_reference_for_grid")


def test_short_clip_is_not_matched(refs_dir):
    a = trace_of(synth.recording(50, 50, seed=10))
    m = match(a, refs_dir)
    assert (m.status, m.reason) == ("not_applicable", "clip_too_short")


def test_no_enf_and_unknown_grid_are_not_applicable(refs_dir):
    t = np.arange(10, dtype=float)
    f = np.full(10, np.nan)
    assert run_match(t, f, 8.0, False, None, refs_dir, None, None, []).reason == "grid_unknown"
    assert run_match(t, f, 8.0, False, 50, refs_dir, None, None, []).reason == "no_enf"


def test_reference_gaps_are_tolerated(tmp_path, reference_series):
    series = reference_series.copy()
    start_index = 86400 + 3 * 3600
    series[start_index + 100 : start_index + 130] = np.nan  # 30 s missing inside the true window
    series[: 86400 // 2] = np.nan  # half a day not yet published
    refs = write_refs(tmp_path, series)
    a = trace_of(synth.from_reference(reference_series, 1.0, start_index, 300, seed=11))
    m = match(a, refs)
    assert m.status == "matched"
    expected = REF_DAY0 + timedelta(seconds=start_index + float(a.track.times_sec[0]))
    assert abs((m.candidates[0].start_utc - expected).total_seconds()) <= 1.0
    assert None in m.overlay.ref_hz


def test_masked_ncc_equals_direct_computation():
    rng = np.random.default_rng(0)
    ref = rng.normal(size=400)
    ref[50:60] = np.nan
    clip = rng.normal(size=40)
    clip[5] = np.nan
    corr, n = masked_ncc(ref, clip, 10)
    for off in (0, 45, 100, 360):
        w = ref[off : off + 40]
        ok = np.isfinite(w) & np.isfinite(clip)
        assert n[off] == ok.sum()
        assert corr[off] == pytest.approx(np.corrcoef(w[ok], clip[ok])[0, 1], abs=1e-9)


GB_SAMPLE = Path(__file__).resolve().parents[2] / "grid-refs" / "fixtures" / "sample"


@pytest.mark.skipif(
    not (GB_SAMPLE / "gb_neso" / "index.json").is_file(), reason="grid-refs sample fixture absent"
)
@pytest.mark.parametrize(("duration", "start_index"), [(600, 3 * 3600 + 17), (360, 20 * 3600 + 333)])
def test_real_gb_reference_day(duration, start_index):
    """Real 1 s GB grid frequency: a clip whose hum follows it is placed to the second."""
    day = np.fromfile(next((GB_SAMPLE / "gb_neso").rglob("*.f32")), dtype="<f4").astype(float)
    a = trace_of(synth.from_reference(day, 1.0, start_index, duration, seed=1))
    m = match(a, GB_SAMPLE)
    assert m.status == "matched"
    best = m.candidates[0]
    day0 = datetime.fromisoformat(next((GB_SAMPLE / "gb_neso").rglob("*.f32")).stem).replace(tzinfo=UTC)
    expected = day0 + timedelta(seconds=start_index + float(a.track.times_sec[0]))
    assert abs((best.start_utc - expected).total_seconds()) <= 1.0
    assert best.rmse_hz < 0.005


@pytest.mark.skipif(
    not (GB_SAMPLE / "gb_neso" / "index.json").is_file(), reason="grid-refs sample fixture absent"
)
def test_real_gb_reference_short_clip_is_not_overclaimed():
    day = np.fromfile(next((GB_SAMPLE / "gb_neso").rglob("*.f32")), dtype="<f4").astype(float)
    a = trace_of(synth.from_reference(day, 1.0, 14 * 3600 + 901, 120, seed=2))
    m = match(a, GB_SAMPLE)
    assert m.status == "inconclusive"
    assert m.candidates[0].confidence < 0.5


@pytest.mark.parametrize(("second_start_delta", "expected_shift"), [(360 + 150, 150), (360 - 200, -200)])
def test_spliced_clip_segments_are_matched_and_the_cut_is_measured(
    reference_series, refs_dir, second_start_delta, expected_shift
):
    first = 86400 + 7 * 3600 + 123
    s = joined(reference_series, [(first, 360), (first + second_start_delta, 300)], seed=7)
    a = analyze_signal(s.samples, s.rate, len(s.samples) / s.rate)
    assert a.edits is not None and a.edits.status == "suspected_edits"
    m = match(a, refs_dir)
    assert [g.status for g in m.segments] == ["matched", "matched"]
    seg1, seg2 = m.segments
    assert abs(seg1.end_sec - 360) <= 2 and seg1.shift_sec is None
    assert abs(seg2.shift_sec - expected_shift) <= 1.0
    first_frame = float(a.track.times_sec[0])
    expected1 = REF_DAY0 + timedelta(seconds=first + first_frame)
    assert abs((seg1.candidate.start_utc - expected1).total_seconds()) <= 1.0


def test_unedited_clip_has_no_segment_matches(reference_series, refs_dir):
    a = trace_of(synth.from_reference(reference_series, 1.0, 50_000, 300, seed=9))
    m = match(a, refs_dir)
    assert m.status == "matched" and m.segments == []


def test_short_segments_are_not_matched(reference_series, refs_dir):
    first = 30_000
    s = joined(reference_series, [(first, 300), (first + 900, 60)], seed=11)
    a = analyze_signal(s.samples, s.rate, len(s.samples) / s.rate)
    assert a.edits is not None and a.edits.status == "suspected_edits"
    m = match(a, refs_dir)
    # A single stretch of 2 minutes or more leaves nothing to compare against.
    assert [g.status for g in m.segments] == ["matched"]
    assert m.segments[0].shift_sec is None
