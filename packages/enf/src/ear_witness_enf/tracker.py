"""Per-frame ENF estimation: STFT around each usable harmonic with sub-bin peak interpolation."""

from dataclasses import dataclass, field

import numpy as np
from scipy import ndimage
from scipy.signal import windows

from .grid import usable_harmonics

MIN_BIN_SPACING_HZ = 0.01
# A frame counts as valid when its strongest harmonic exceeds this SNR (peak bin over the mean
# noise power of a ring around the band). Noise alone crosses it in well under 1% of frames.
FRAME_SNR_DB = 11.0
# Weaker harmonics still contribute when they agree with the strongest one.
HARMONIC_SNR_DB = 8.0
BATCH_FRAMES = 32
HANN_EFFICIENCY = 1.6
TREND_FRAMES = 21
# Largest distance (Hz, at the fundamental) between a frame's peak and the first-pass trend.
TRACK_TOL_HZ = 0.1


@dataclass
class HarmonicBand:
    harmonic: int
    freqs_hz: np.ndarray
    power: np.ndarray  # (frames, bins)


@dataclass
class Track:
    nominal_hz: int
    frame_sec: float
    hop_sec: float
    times_sec: np.ndarray
    freq_hz: np.ndarray  # NaN where the frame is unreliable
    snr_db: np.ndarray
    sigma_hz: np.ndarray  # CRLB-style 1-sigma error per frame, NaN where invalid
    harmonics: list[int]
    harmonic_usage: dict[int, float]
    dominant_harmonic: int
    bands: list[HarmonicBand] = field(default_factory=list)

    @property
    def valid(self) -> np.ndarray:
        return np.isfinite(self.freq_hz)


def band_half_width(k: int) -> float:
    return max(1.0, 0.5 * k)


def _next_pow2(n: int) -> int:
    return 1 << (int(n) - 1).bit_length()


def frame_count(n_samples: int, frame: int, hop: int) -> int:
    return 0 if n_samples < frame else 1 + (n_samples - frame) // hop


def track_enf(x: np.ndarray, rate: int, nominal_hz: int, frame_sec: float, hop_sec: float) -> Track:
    frame = round(frame_sec * rate)
    hop = max(1, round(hop_sec * rate))
    n_frames = frame_count(len(x), frame, hop)
    nfft = _next_pow2(max(frame, int(np.ceil(rate / MIN_BIN_SPACING_HZ))))
    bin_hz = rate / nfft
    win = windows.hann(frame, sym=False)
    harmonics = usable_harmonics(nominal_hz, rate)

    layout = []
    for k in harmonics:
        fk = k * nominal_hz
        bw = band_half_width(k)
        lo, hi = round((fk - bw) / bin_hz), round((fk + bw) / bin_hz)
        ring_lo = (round((fk - bw - 4.0) / bin_hz), round((fk - bw - 0.5) / bin_hz))
        ring_hi = (round((fk + bw + 0.5) / bin_hz), round((fk + bw + 4.0) / bin_hz))
        layout.append((k, lo, hi, ring_lo, ring_hi))

    band_power = {k: np.empty((n_frames, hi - lo + 1)) for k, lo, hi, _, _ in layout}
    floor = {k: np.empty(n_frames) for k in harmonics}
    view = np.lib.stride_tricks.sliding_window_view(x, frame)[::hop] if n_frames else np.empty((0, frame))
    for start in range(0, n_frames, BATCH_FRAMES):
        spec = np.fft.rfft(view[start : start + BATCH_FRAMES] * win, n=nfft, axis=1)
        for k, lo, hi, ring_lo, ring_hi in layout:
            p = np.abs(spec[:, lo : hi + 1]) ** 2
            band_power[k][start : start + len(p)] = p
            ring = np.concatenate(
                [spec[:, ring_lo[0] : ring_lo[1] + 1], spec[:, ring_hi[0] : ring_hi[1] + 1]], axis=1
            )
            # Median of exponential power is ln2 times its mean.
            floor[k][start : start + len(p)] = np.median(np.abs(ring) ** 2, axis=1) / np.log(2.0)

    t_frame = frame / rate
    picks = [(k, band_power[k], floor[k], lo) for k, lo, _hi, _, _ in layout]
    est, snr = _pick_peaks(picks, bin_hz, n_frames, None)
    freq, sig, frame_snr, usage = _combine(est, snr, harmonics, t_frame)
    freq = _reject_outliers(freq, sig)
    if np.isfinite(freq).sum() >= 3:
        # Second pass: search each frame only near the robust trend of the first pass, so a noise
        # peak that persists for a few overlapping frames cannot capture the track.
        valid = np.isfinite(freq)
        filled = np.interp(np.arange(n_frames), np.flatnonzero(valid), freq[valid])
        trend = ndimage.median_filter(filled, size=TREND_FRAMES, mode="nearest")
        est, snr = _pick_peaks(picks, bin_hz, n_frames, trend)
        freq, sig, frame_snr, usage = _combine(est, snr, harmonics, t_frame)
        freq = _reject_outliers(freq, sig)
    sig[~np.isfinite(freq)] = np.nan
    n_valid = max(1, int(np.isfinite(freq).sum()))
    harmonic_usage = {k: float(usage[j] / n_valid) for j, k in enumerate(harmonics)}
    mean_snr = [float(np.mean(10.0 ** (snr[j] / 10.0))) if n_frames else 0.0 for j in range(len(harmonics))]
    dominant = harmonics[int(np.argmax(mean_snr))]

    bands = [HarmonicBand(k, (np.arange(lo, hi + 1) * bin_hz), band_power[k]) for k, lo, hi, _, _ in layout]
    return Track(
        nominal_hz=nominal_hz,
        frame_sec=t_frame,
        hop_sec=hop / rate,
        times_sec=(frame / 2 + np.arange(n_frames) * hop) / rate,
        freq_hz=freq,
        snr_db=frame_snr,
        sigma_hz=sig,
        harmonics=harmonics,
        harmonic_usage=harmonic_usage,
        dominant_harmonic=dominant,
        bands=bands,
    )


def _reject_outliers(freq: np.ndarray, sigma: np.ndarray, size: int = 9) -> np.ndarray:
    """Drop isolated frames that disagree with their neighbourhood (noise peaks picked by chance)."""
    valid = np.isfinite(freq)
    if valid.sum() < 3:
        return freq
    filled = np.interp(np.arange(len(freq)), np.flatnonzero(valid), freq[valid])
    local = ndimage.median_filter(filled, size=size, mode="nearest")
    tol = np.maximum(0.03, 6.0 * np.nan_to_num(sigma, nan=0.0))
    out = freq.copy()
    out[valid & (np.abs(freq - local) > tol)] = np.nan
    return out


def _pick_peaks(
    picks: list[tuple[int, np.ndarray, np.ndarray, int]],
    bin_hz: float,
    n_frames: int,
    trend: np.ndarray | None,
) -> tuple[np.ndarray, np.ndarray]:
    """Per harmonic and frame: interpolated peak frequency (at the fundamental) and peak SNR in dB."""
    est = np.full((len(picks), n_frames), np.nan)
    snr = np.full((len(picks), n_frames), -np.inf)
    rows = np.arange(n_frames)
    for j, (k, p, floor, lo) in enumerate(picks):
        if n_frames == 0:
            continue
        bins_f = (lo + np.arange(p.shape[1])) * bin_hz / k
        if trend is None:
            allowed = np.ones(p.shape, dtype=bool)
        else:
            allowed = np.abs(bins_f[None, :] - trend[:, None]) <= TRACK_TOL_HZ
        masked = np.where(allowed, p, -np.inf)
        idx = np.argmax(masked, axis=1)
        peak = p[rows, idx]
        has = allowed[rows, idx]
        snr[j] = np.where(has, 10.0 * np.log10(np.maximum(peak, 1e-300) / np.maximum(floor, 1e-300)), -np.inf)
        safe = np.clip(idx, 1, p.shape[1] - 2)
        inner = has & (idx > 0) & (idx < p.shape[1] - 1) & allowed[rows, safe - 1] & allowed[rows, safe + 1]
        a = np.log(np.maximum(p[rows, safe - 1], 1e-300))
        b = np.log(np.maximum(p[rows, safe], 1e-300))
        c = np.log(np.maximum(p[rows, safe + 1], 1e-300))
        denom = a - 2.0 * b + c
        delta = np.where(denom < 0, 0.5 * (a - c) / np.where(denom < 0, denom, -1.0), 0.0)
        f = (lo + safe + np.clip(delta, -0.5, 0.5)) * bin_hz / k
        est[j] = np.where(inner, f, np.nan)
    return est, snr


def _combine(
    est: np.ndarray, snr: np.ndarray, harmonics: list[int], t_frame: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Inverse-variance combination of harmonics that agree with the most precise one."""
    n_frames = est.shape[1]
    snr_lin = 10.0 ** (snr / 10.0)
    ks = np.array(harmonics, dtype=float)[:, None]
    # CRLB of a real tone in white noise, expressed with the peak-bin SNR of a Hann frame
    # (A^2/sigma^2 = 6 snr / N): sigma_f = sqrt(4 / snr) / (2 pi T). HANN_EFFICIENCY covers the
    # window's loss against the ideal estimator. Divided by k at harmonic k.
    sigma = HANN_EFFICIENCY * np.sqrt(4.0 / np.maximum(snr_lin, 1e-12)) / (2.0 * np.pi * t_frame) / ks
    freq = np.full(n_frames, np.nan)
    sig = np.full(n_frames, np.nan)
    frame_snr = np.max(snr, axis=0) if n_frames else np.empty(0)
    usage = np.zeros(len(harmonics))
    for i in range(n_frames):
        if frame_snr[i] < FRAME_SNR_DB:
            continue
        cand = np.isfinite(est[:, i]) & (snr[:, i] >= HARMONIC_SNR_DB)
        if not cand.any():
            continue
        w = np.where(cand, 1.0 / sigma[:, i] ** 2, 0.0)
        ref = int(np.argmax(w))
        tol = np.maximum(0.02, 5.0 * np.sqrt(sigma[:, i] ** 2 + sigma[ref, i] ** 2))
        use = cand & (np.abs(est[:, i] - est[ref, i]) <= tol)
        wu = w[use]
        freq[i] = float(np.sum(est[use, i] * wu) / np.sum(wu))
        sig[i] = float(1.0 / np.sqrt(np.sum(wu)))
        usage[use] += 1
    return freq, sig, frame_snr, usage
