"""Decide between the 50 Hz and 60 Hz grids from long-window spectral evidence."""

from dataclasses import dataclass

import numpy as np
from scipy import signal

GRIDS = (50, 60)
HARMONICS = (1, 2, 3, 4)
# A harmonic is only measured when its noise ring fits below Nyquist with this margin (Hz).
NYQUIST_MARGIN_HZ = 12.0
NOISE_RING_HZ = (3.0, 10.0)
WELCH_SEGMENT_SEC = 16.0
# Pure noise scores roughly 4-7 dB on this statistic; a real hum clears 10 dB comfortably.
MIN_COMBINED_SNR_DB = 10.0
MIN_MARGIN_DB = 3.0


@dataclass(frozen=True)
class HarmonicScore:
    harmonic: int
    freq_hz: float
    snr_db: float


@dataclass(frozen=True)
class GridCandidate:
    nominal_hz: int
    combined_snr_db: float
    harmonics: list[HarmonicScore]


@dataclass(frozen=True)
class GridDecision:
    nominal_hz: int | None
    requested: str
    confidence: float
    candidates: list[GridCandidate]
    dominant_harmonic: int | None
    # Grid whose band holds the most hum, even when no decision is made; used to show frame SNRs.
    strongest_hz: int


def usable_harmonics(nominal_hz: int, rate: int) -> list[int]:
    nyquist = rate / 2.0
    return [k for k in HARMONICS if k * nominal_hz + NOISE_RING_HZ[1] + NYQUIST_MARGIN_HZ <= nyquist] or [1]


def _sigmoid(x: float) -> float:
    return float(1.0 / (1.0 + np.exp(-x)))


def _peak_half_width(k: int) -> float:
    # Real grids wander up to about +-0.2 Hz, which smears harmonic k by k times that.
    return min(0.3 * k, 1.0)


def _score_grid(freqs: np.ndarray, psd: np.ndarray, nominal: int, rate: int) -> GridCandidate:
    scores: list[HarmonicScore] = []
    for k in usable_harmonics(nominal, rate):
        fk = k * nominal
        dist = np.abs(freqs - fk)
        peak_mask = dist <= _peak_half_width(k)
        ring_mask = (dist >= NOISE_RING_HZ[0]) & (dist <= NOISE_RING_HZ[1])
        if not peak_mask.any() or ring_mask.sum() < 4:
            continue
        floor = float(np.median(psd[ring_mask]))
        peak = float(np.max(psd[peak_mask]))
        snr_db = 10.0 * np.log10(max(peak, 1e-300) / max(floor, 1e-300))
        scores.append(HarmonicScore(k, float(fk), float(snr_db)))
    if not scores:
        scores.append(HarmonicScore(1, float(nominal), 0.0))
    # Mean of the two strongest harmonics in linear power: one clear harmonic is enough evidence,
    # while a single noise spike across four bands is diluted.
    top = sorted((10 ** (s.snr_db / 10.0) for s in scores), reverse=True)[:2]
    combined = 10.0 * np.log10(sum(top) / len(top))
    return GridCandidate(nominal, float(combined), scores)


def detect_grid(x: np.ndarray, rate: int, requested: str) -> GridDecision:
    nperseg = int(min(len(x), WELCH_SEGMENT_SEC * rate))
    freqs, psd = signal.welch(x, fs=rate, window="hann", nperseg=nperseg, noverlap=nperseg // 2)
    cands = [_score_grid(freqs, psd, g, rate) for g in GRIDS]
    by_hz = {c.nominal_hz: c for c in cands}
    strongest = max(cands, key=lambda c: c.combined_snr_db)
    other = min(cands, key=lambda c: c.combined_snr_db)
    margin = strongest.combined_snr_db - other.combined_snr_db

    if requested in ("50", "60"):
        chosen = by_hz[int(requested)]
        nominal: int | None = chosen.nominal_hz
        confidence = _sigmoid((chosen.combined_snr_db - MIN_COMBINED_SNR_DB) / 1.5)
    elif strongest.combined_snr_db >= MIN_COMBINED_SNR_DB and margin >= MIN_MARGIN_DB:
        chosen = strongest
        nominal = chosen.nominal_hz
        confidence = _sigmoid((margin - 4.0) / 1.5) * _sigmoid(
            (chosen.combined_snr_db - MIN_COMBINED_SNR_DB) / 1.5
        )
    else:
        chosen = strongest
        nominal = None
        confidence = 0.0

    dominant = max(chosen.harmonics, key=lambda h: h.snr_db).harmonic if nominal is not None else None
    return GridDecision(
        nominal_hz=nominal,
        requested=requested,
        confidence=float(np.clip(confidence, 0.0, 1.0)),
        candidates=cands,
        dominant_harmonic=dominant,
        strongest_hz=chosen.nominal_hz,
    )
