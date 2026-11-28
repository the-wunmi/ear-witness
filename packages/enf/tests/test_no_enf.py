import numpy as np

from ear_witness_enf import synth
from ear_witness_enf.analyze import analyze_signal


def run(x: np.ndarray, rate: int = 1000, grid: str = "auto"):
    return analyze_signal(x, rate, len(x) / rate, grid)


def test_white_noise_is_no_enf():
    for seed in range(4):
        a = run(synth.noise_only(120, seed=seed).samples)
        assert not a.detected
        assert a.grid.nominal_hz is None
        assert a.grid.confidence == 0.0
        assert a.no_enf_reason == "no_hum"
        assert a.edits is None


def test_coloured_noise_is_no_enf():
    rng = np.random.default_rng(11)
    brown = np.cumsum(rng.normal(size=120_000))
    brown -= np.convolve(brown, np.ones(501) / 501, mode="same")
    a = run(brown)
    assert not a.detected
    assert a.grid.nominal_hz is None


def test_forced_grid_on_noise_is_still_no_enf():
    a = run(synth.noise_only(120, seed=5).samples, grid="50")
    assert a.grid.nominal_hz == 50
    assert not a.detected
    assert a.no_enf_reason in ("no_hum", "low_snr")


def test_weak_hum_is_low_snr_not_a_guess():
    s = synth.recording(120, 50, seed=3, amplitude=0.002, noise=0.05)
    a = run(s.samples)
    assert not a.detected


def test_silence():
    a = run(np.zeros(60_000))
    assert not a.detected
    assert a.no_enf_reason == "silent_or_clipped"


def test_constant_synthetic_tone_is_not_mains_like():
    t = np.arange(120_000) / 1000
    rng = np.random.default_rng(0)
    x = 0.02 * np.sin(2 * np.pi * 50.0 * t) + rng.normal(0, 0.02, t.size)
    a = run(x)
    assert a.grid.nominal_hz == 50
    assert not a.detected
    assert a.no_enf_reason == "not_mains_like"


def test_clip_shorter_than_a_frame():
    s = synth.recording(6, 50, seed=1)
    a = run(s.samples)
    assert a.grid.nominal_hz == 50
    assert not a.detected
    assert a.no_enf_reason == "too_short"
