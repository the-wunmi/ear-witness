import numpy as np
import pytest

from ear_witness_enf import synth
from ear_witness_enf.analyze import analyze_signal


def run(s: synth.Synthetic, grid: str = "auto"):
    return analyze_signal(s.samples, s.rate, len(s.samples) / s.rate, grid)


def trace_rmse(a, s: synth.Synthetic) -> float:
    v = a.track.valid
    return float(np.sqrt(np.mean((a.track.freq_hz[v] - s.true_at(a.track.times_sec[v])) ** 2)))


@pytest.mark.parametrize("nominal", [50, 60])
@pytest.mark.parametrize("seed", [1, 2, 3])
def test_grid_decided_and_trace_recovered(nominal, seed):
    s = synth.recording(180, nominal, seed=seed)
    a = run(s)
    assert a.grid.nominal_hz == nominal
    assert a.grid.confidence >= 0.95
    assert a.detected and a.no_enf_reason is None
    assert a.track.valid.mean() >= 0.95
    assert trace_rmse(a, s) < 0.004


def test_trace_rmse_at_good_snr_is_about_one_millihertz():
    s = synth.recording(180, 50, seed=4, noise=0.01)
    a = run(s)
    assert trace_rmse(a, s) < 0.002


def test_error_bar_is_honest():
    """The reported 1-sigma frame error should be the right size for the actual error."""
    for noise in (0.03, 0.08):
        s = synth.recording(240, 50, seed=5, noise=noise)
        a = run(s)
        assert 0.6 < trace_rmse(a, s) / a.frame_error_hz < 1.6


def test_grid_from_single_harmonic():
    """Hum often survives only at the 2nd harmonic (rectifier buzz); the grid must still be found."""
    s = synth.recording(120, 60, seed=6, harmonics={2: 1.0})
    a = run(s)
    assert a.grid.nominal_hz == 60
    assert a.grid.dominant_harmonic == 2
    assert a.detected


def test_low_sample_rate_drops_harmonics():
    s = synth.recording(120, 50, seed=7, rate=400)
    a = run(s)
    assert a.grid.nominal_hz == 50
    assert max(a.track.harmonics) < 4


def test_forced_grid_is_respected():
    s = synth.recording(120, 50, seed=8)
    a = run(s, grid="60")
    assert a.grid.nominal_hz == 60
    assert a.grid.confidence < 0.5
    assert not a.detected
    assert any(w["code"] == "forced_grid_weak" for w in a.warnings)


def test_deterministic():
    s = synth.recording(90, 50, seed=9)
    a, b = run(s), run(s)
    assert np.array_equal(a.track.freq_hz, b.track.freq_hz, equal_nan=True)
    assert a.grid.confidence == b.grid.confidence
