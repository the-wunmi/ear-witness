import numpy as np
import pytest

from ear_witness_enf import synth
from ear_witness_enf.analyze import analyze_signal


def run(s: synth.Synthetic):
    return analyze_signal(s.samples, s.rate, len(s.samples) / s.rate)


@pytest.mark.parametrize(
    ("seed", "nominal", "splice", "phase", "step"),
    [
        (1, 50, 47.3, 2.0, 0.03),
        (2, 60, 61.8, -1.5, 0.0),
        (3, 50, 75.1, 3.0, -0.02),
        (4, 60, 38.6, 1.2, 0.01),
        (5, 50, 90.4, -2.5, 0.05),
    ],
)
def test_phase_splice_located_within_half_a_second(seed, nominal, splice, phase, step):
    a = run(synth.spliced(120, splice, nominal, seed=seed, phase_jump=phase, freq_step_hz=step))
    assert a.edits.status == "suspected_edits"
    assert len(a.edits.events) == 1
    event = a.edits.events[0]
    assert abs(event.time_sec - splice) <= 0.5
    assert event.confidence >= 0.8
    assert event.phase_rad == pytest.approx(min(abs(phase), 2 * np.pi - abs(phase)), abs=0.4)
    assert [s[0] for s in a.edits.segments] == [0.0, event.time_sec]


def test_frequency_step_without_phase_jump_within_two_seconds():
    a = run(synth.spliced(120, 61.3, 50, seed=2, phase_jump=0.0, freq_step_hz=0.08))
    assert len(a.edits.events) == 1
    event = a.edits.events[0]
    assert event.kind == "frequency_jump"
    assert abs(event.time_sec - 61.3) <= 2.0
    assert event.magnitude_hz == pytest.approx(0.08, abs=0.02)


@pytest.mark.parametrize("seed", range(6))
@pytest.mark.parametrize("noise", [0.05, 0.15])
def test_unedited_recordings_have_no_splices(seed, noise):
    a = run(synth.recording(300, 50 if seed % 2 else 60, seed=40 + seed, noise=noise))
    assert a.detected
    assert a.edits.status == "no_edits_found"
    assert a.edits.events == []
    assert len(a.edits.segments) == 1


def test_hum_dropout_is_a_gap():
    s = synth.recording(180, 50, seed=12)
    clean = synth.recording(180, 50, seed=12, noise=0.0)
    x = s.samples.copy()
    cut = slice(80_000, 96_000)
    x[cut] -= clean.samples[cut]
    a = analyze_signal(x, s.rate, 180.0)
    gaps = [e for e in a.edits.events if e.kind == "gap"]
    assert len(gaps) == 1
    assert 76 <= gaps[0].time_sec <= 90
    assert gaps[0].gap_sec >= 5
