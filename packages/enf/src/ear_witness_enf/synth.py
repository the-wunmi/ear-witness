"""Synthetic recordings with a known ENF, used by `enf selftest` and the test-suite."""

from dataclasses import dataclass

import numpy as np
from scipy import interpolate, ndimage

DEFAULT_HARMONICS = {1: 1.0, 2: 0.6, 3: 0.35, 4: 0.2}


@dataclass(frozen=True)
class Synthetic:
    samples: np.ndarray
    rate: int
    enf_hz: np.ndarray  # true instantaneous fundamental frequency per sample

    def true_at(self, times_sec: np.ndarray) -> np.ndarray:
        return np.interp(times_sec, np.arange(len(self.enf_hz)) / self.rate, self.enf_hz)


def wandering_enf(duration_sec: float, nominal_hz: float, seed: int, per_sec: bool = False) -> np.ndarray:
    """Smooth mean-reverting wander resembling real grid frequency.

    About 30 mHz spread with second-to-second changes around 1 mHz. Returns one value per
    second when per_sec, otherwise 10 values per second.
    """
    rng = np.random.default_rng(seed)
    n = int(np.ceil(duration_sec)) + 32
    tau, spread = 300.0, 0.03
    a = np.exp(-1.0 / tau)
    shocks = rng.normal(0.0, np.sqrt(1 - a * a), n)
    dev = np.empty(n)
    dev[0] = rng.normal()
    for i in range(1, n):
        dev[i] = a * dev[i - 1] + shocks[i]
    # The unit-variance process barely loses variance to a 2 s smoothing next to tau = 300 s.
    dev = ndimage.gaussian_filter1d(dev, 2.0, mode="nearest") * spread
    if per_sec:
        return nominal_hz + dev
    fine = np.arange(int(np.ceil(duration_sec * 10)) + 2) * 0.1
    return nominal_hz + interpolate.CubicSpline(np.arange(n), dev)(fine)


def tone(
    enf_hz: np.ndarray,
    rate: int,
    amplitude: float = 0.02,
    harmonics: dict[int, float] | None = None,
    phase: float = 0.0,
) -> np.ndarray:
    """Mains-like hum whose fundamental follows enf_hz (one value per output sample)."""
    harmonics = harmonics or DEFAULT_HARMONICS
    theta = 2.0 * np.pi * np.cumsum(enf_hz) / rate + phase
    out = np.zeros(len(enf_hz))
    for k, rel in harmonics.items():
        out += amplitude * rel * np.cos(k * theta + 0.7 * k)
    return out


def recording(
    duration_sec: float,
    nominal_hz: float = 50.0,
    seed: int = 0,
    rate: int = 1000,
    amplitude: float = 0.02,
    noise: float = 0.05,
    harmonics: dict[int, float] | None = None,
) -> Synthetic:
    n = round(duration_sec * rate)
    coarse = wandering_enf(duration_sec, nominal_hz, seed)
    enf = np.interp(np.arange(n) / rate, np.arange(len(coarse)) * 0.1, coarse)
    rng = np.random.default_rng(seed + 10_000)
    x = tone(enf, rate, amplitude, harmonics, phase=rng.uniform(0, 2 * np.pi))
    return Synthetic(x + rng.normal(0.0, noise, n), rate, enf)


def noise_only(duration_sec: float, rate: int = 1000, seed: int = 0, level: float = 0.05) -> Synthetic:
    rng = np.random.default_rng(seed)
    n = round(duration_sec * rate)
    return Synthetic(rng.normal(0.0, level, n), rate, np.full(n, np.nan))


def spliced(
    duration_sec: float,
    splice_sec: float,
    nominal_hz: float = 50.0,
    seed: int = 0,
    rate: int = 1000,
    phase_jump: float = 2.0,
    freq_step_hz: float = 0.03,
    amplitude: float = 0.02,
    noise: float = 0.05,
) -> Synthetic:
    """Two takes joined at splice_sec: the ENF steps by freq_step_hz and the hum phase jumps."""
    n = round(duration_sec * rate)
    cut = round(splice_sec * rate)
    coarse = wandering_enf(duration_sec, nominal_hz, seed)
    enf = np.interp(np.arange(n) / rate, np.arange(len(coarse)) * 0.1, coarse)
    enf[cut:] += freq_step_hz
    theta = 2.0 * np.pi * np.cumsum(enf) / rate
    theta[cut:] += phase_jump
    out = np.zeros(n)
    for k, rel in DEFAULT_HARMONICS.items():
        out += amplitude * rel * np.cos(k * theta + 0.7 * k)
    rng = np.random.default_rng(seed + 20_000)
    return Synthetic(out + rng.normal(0.0, noise, n), rate, enf)


def from_reference(
    reference_hz: np.ndarray,
    period_sec: float,
    start_index: int,
    duration_sec: float,
    rate: int = 1000,
    seed: int = 0,
    amplitude: float = 0.02,
    noise: float = 0.05,
) -> Synthetic:
    """Recording whose hum follows a reference series starting at reference sample start_index.

    Reference sample i describes the interval [i, i + 1) periods, so it is placed at its centre.
    """
    n = round(duration_sec * rate)
    t = start_index * period_sec + np.arange(n) / rate
    centres = (np.arange(len(reference_hz)) + 0.5) * period_sec
    enf = np.interp(t, centres, reference_hz)
    rng = np.random.default_rng(seed)
    x = tone(enf, rate, amplitude, phase=rng.uniform(0, 2 * np.pi))
    return Synthetic(x + rng.normal(0.0, noise, n), rate, enf)
