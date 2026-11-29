"""Time matching: slide the extracted ENF curve along public grid frequency references."""

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

import numpy as np
from scipy import signal

from .refs import RefSource

MIN_VALID_SAMPLES = 60
MIN_OVERLAP_SEC = 120.0
MATCH_Z = 5.0
MATCH_CORR = 0.8
SEPARATION_SEC = 300.0
TOP_K = 10
BLOCK_DAYS = 7
HIGHPASS_SEC = 60.0
# Generous enough for recorder clock errors up to ~1000 ppm (50 mHz at 50 Hz).
RMSE_GATE_HZ = 0.06
MIN_SEGMENT_SEC = 120.0
MAX_SEGMENTS = 8


@dataclass(frozen=True)
class Candidate:
    rank: int
    start_utc: datetime
    end_utc: datetime
    source: str
    area: str
    correlation: float
    rmse_hz: float
    z: float
    confidence: float
    overlap: int
    # Recording time (s) that start_utc describes: the first frame centre of the matched stretch.
    align_sec: float = 0.0


@dataclass(frozen=True)
class Searched:
    source: str
    area: str
    start_utc: datetime
    end_utc: datetime
    offsets: int
    period_sec: float = 1.0


@dataclass(frozen=True)
class Overlay:
    rank: int
    offsets_sec: list[float]
    enf_hz: list[float | None]
    ref_hz: list[float | None]


@dataclass(frozen=True)
class Match:
    status: str
    reason: str | None
    nominal_hz: int | None
    searched: list[Searched]
    candidates: list[Candidate]
    overlay: Overlay | None
    # For rendering: the best candidate's curves.
    best_start: datetime | None = None
    segments: list["SegmentMatch"] = field(default_factory=list)


@dataclass(frozen=True)
class SegmentMatch:
    start_sec: float
    end_sec: float
    status: str
    reason: str | None
    candidate: Candidate | None
    # Where the segment's matched time sits relative to the previous matched segment, compared with
    # continuous playback: positive means material was removed, negative means it was repeated.
    shift_sec: float | None


def not_applicable(reason: str, nominal_hz: int | None) -> Match:
    return Match("not_applicable", reason, nominal_hz, [], [], None)


def _sigmoid(x: float) -> float:
    return float(1.0 / (1.0 + np.exp(-x)))


def resample_clip(times: np.ndarray, freq: np.ndarray, period: float) -> tuple[float, np.ndarray]:
    """Clip curve on a uniform grid of the reference period, NaN where frames are unreliable."""
    valid = np.isfinite(freq)
    t0 = float(times[0])
    n = int(np.floor((times[-1] - t0) / period + 1e-9)) + 1
    grid = t0 + np.arange(n) * period
    values = np.interp(grid, times[valid], freq[valid]) if valid.any() else np.full(n, np.nan)
    nearest = np.clip(np.searchsorted(times, grid), 0, len(times) - 1)
    prev = np.clip(nearest - 1, 0, len(times) - 1)
    pick = np.where(np.abs(times[prev] - grid) < np.abs(times[nearest] - grid), prev, nearest)
    values[~valid[pick]] = np.nan
    return t0, values


def smooth_nan(x: np.ndarray, width: int) -> np.ndarray:
    """Hann-weighted moving average that ignores NaN (normalized convolution)."""
    if width <= 1:
        return x.copy()
    width |= 1
    kernel = signal.windows.hann(width + 2)[1:-1]
    mask = np.isfinite(x)
    num = signal.oaconvolve(np.where(mask, x, 0.0), kernel, mode="same")
    den = signal.oaconvolve(mask.astype(float), kernel, mode="same")
    out = np.full_like(x, np.nan)
    good = mask & (den > 0.5 * kernel.sum())
    out[good] = num[good] / den[good]
    return out


def highpass_nan(x: np.ndarray, width: int) -> np.ndarray:
    """Remove the moving mean (NaN-aware), keeping the fine structure that makes ENF distinctive.

    Slow drifts look alike across hours, so correlating them yields many near-equal peaks.
    """
    width |= 1
    kernel = np.ones(width)
    mask = np.isfinite(x)
    num = signal.oaconvolve(np.where(mask, x, 0.0), kernel, mode="same")
    den = signal.oaconvolve(mask.astype(float), kernel, mode="same")
    out = np.full_like(x, np.nan)
    good = mask & (den > 0.5 * width)
    out[good] = x[good] - num[good] / den[good]
    return out


def _fisher(r: np.ndarray) -> np.ndarray:
    """Fisher z-transform: correlations become roughly normal with comparable spread near +-1,
    so the standard score of a near-perfect correlation is not squashed by the bound at 1."""
    return np.arctanh(np.clip(r, -0.999999, 0.999999))


def _subsample(corr: np.ndarray, i: int) -> float:
    """Fractional offset of the correlation peak by parabolic interpolation."""
    if i <= 0 or i >= len(corr) - 1 or not np.all(np.isfinite(corr[i - 1 : i + 2])):
        return 0.0
    a, b, c = corr[i - 1], corr[i], corr[i + 1]
    denom = a - 2.0 * b + c
    return float(np.clip(0.5 * (a - c) / denom, -0.5, 0.5)) if denom < 0 else 0.0


def masked_rmse(ref: np.ndarray, clip: np.ndarray) -> np.ndarray:
    """RMS difference of the absolute curves at every 'valid' offset over samples valid in both."""
    mr = np.isfinite(ref).astype(float)
    mc = np.isfinite(clip).astype(float)
    r0 = np.where(mr > 0, ref, 0.0)
    c0 = np.where(mc > 0, clip, 0.0)
    n = np.rint(signal.correlate(mr, mc, mode="valid", method="fft"))
    sq = (
        signal.correlate(mr, c0 * c0, mode="valid", method="fft")
        + signal.correlate(r0 * r0, mc, mode="valid", method="fft")
        - 2.0 * signal.correlate(r0, c0, mode="valid", method="fft")
    )
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.sqrt(np.maximum(sq, 0.0) / n)


def masked_ncc(ref: np.ndarray, clip: np.ndarray, min_overlap: int) -> tuple[np.ndarray, np.ndarray]:
    """Normalized cross-correlation at every 'valid' offset, using only samples valid in both."""
    mr = np.isfinite(ref).astype(float)
    mc = np.isfinite(clip).astype(float)
    r0 = np.where(mr > 0, ref, 0.0)
    c0 = np.where(mc > 0, clip, 0.0)

    def xc(a: np.ndarray, b: np.ndarray) -> np.ndarray:
        return signal.correlate(a, b, mode="valid", method="fft")

    n = np.rint(xc(mr, mc))
    sr, srr = xc(r0, mc), xc(r0 * r0, mc)
    sc, scc = xc(mr, c0), xc(mr, c0 * c0)
    scr = xc(r0, c0)
    with np.errstate(invalid="ignore", divide="ignore"):
        cov = scr - sc * sr / n
        vr = srr - sr * sr / n
        vc = scc - sc * sc / n
        corr = cov / np.sqrt(vr * vc)
    bad = (n < min_overlap) | ~(vr > 1e-12) | ~(vc > 1e-12) | ~np.isfinite(corr)
    corr[bad] = np.nan
    return np.clip(corr, -1.0, 1.0), n


def _pick(offsets: np.ndarray, corr: np.ndarray, separation: int, k: int) -> list[int]:
    order = np.argsort(-corr, kind="stable")
    chosen: list[int] = []
    for i in order:
        if not np.isfinite(corr[i]):
            break
        if all(abs(int(offsets[i]) - int(offsets[j])) >= separation for j in chosen):
            chosen.append(int(i))
            if len(chosen) == k:
                break
    return chosen


def _floor_to_period(t: datetime, period: float) -> datetime:
    day = datetime(t.year, t.month, t.day, tzinfo=UTC)
    secs = (t - day).total_seconds()
    return day + timedelta(seconds=np.floor(secs / period) * period)


def match_trace(
    times: np.ndarray,
    freq: np.ndarray,
    frame_sec: float,
    nominal_hz: int,
    sources: list[RefSource],
    time_from: datetime | None = None,
    time_to: datetime | None = None,
) -> Match:
    grid_sources = [s for s in sources if s.nominal_hz == nominal_hz]
    if not grid_sources:
        return Match("no_reference", "no_reference_for_grid", nominal_hz, [], [], None)

    pool: list[dict] = []
    searched: list[Searched] = []
    stats = np.zeros(3)  # count, sum, sum of squares of Fisher-z correlations over all offsets
    clip_cache: dict[float, tuple[float, np.ndarray]] = {}
    for src in grid_sources:
        period = src.period_sec
        if period not in clip_cache:
            clip_cache[period] = resample_clip(times, freq, period)
        t0, clip = clip_cache[period]
        valid_count = int(np.isfinite(clip).sum())
        if valid_count < MIN_VALID_SAMPLES:
            return not_applicable("clip_too_short", nominal_hz)
        m = len(clip)
        clip_span = timedelta(seconds=(m - 1) * period)
        # Candidate start times are reference sample instants for the clip's first sample.
        lo = datetime(src.first_day.year, src.first_day.month, src.first_day.day, tzinfo=UTC)
        hi = (
            datetime(src.last_day.year, src.last_day.month, src.last_day.day, tzinfo=UTC)
            + timedelta(days=1)
            - clip_span
            - timedelta(seconds=period)
        )
        if time_from is not None:
            lo = max(lo, _floor_to_period(time_from, period))
        if time_to is not None:
            # The window bounds the whole recording, so the clip must also end by time_to.
            hi = min(hi, _floor_to_period(time_to - clip_span, period))
        if hi < lo:
            continue
        min_overlap = max(MIN_VALID_SAMPLES, int(0.6 * valid_count))
        smooth_w = max(1, round(frame_sec / period))
        separation = round(SEPARATION_SEC / period)
        hp_w = max(3, round(HIGHPASS_SEC / period))
        clip_c = clip - nominal_hz
        clip_hp = highpass_nan(clip_c, hp_w)
        total_offsets = 0
        block = timedelta(days=BLOCK_DAYS)
        start = lo
        while start <= hi:
            stop = min(hi, start + block - timedelta(seconds=period))
            pad = timedelta(seconds=(smooth_w + hp_w) * period)
            load_t0, raw = src.load(start - pad, stop + clip_span + timedelta(seconds=period) + pad)
            skip = round((start - load_t0).total_seconds() / period)
            ref = smooth_nan(raw - nominal_hz, smooth_w)
            n_off = round((stop - start).total_seconds() / period) + 1
            seg = ref[skip : skip + n_off + m - 1]
            seg_hp = highpass_nan(ref, hp_w)[skip : skip + n_off + m - 1]
            corr, overlap = masked_ncc(seg_hp, clip_hp, min_overlap)
            total_offsets += len(corr)
            good = np.isfinite(corr)
            fz = _fisher(corr[good])
            stats += (good.sum(), fz.sum(), np.square(fz).sum())
            offsets = np.arange(len(corr))
            # Both curves measure the same grid, so a true match also agrees in absolute level.
            # The gate only excludes offsets that are clearly off; the significance uses them all.
            plausible = np.where(masked_rmse(seg, clip_c) <= RMSE_GATE_HZ, corr, np.nan)
            for i in _pick(offsets, plausible, separation, TOP_K):
                window = seg[i : i + m]
                both = np.isfinite(window) & np.isfinite(clip_c)
                rmse = float(np.sqrt(np.mean((window[both] - clip_c[both]) ** 2)))
                raw_corr = float(np.corrcoef(window[both], clip_c[both])[0, 1]) if both.sum() > 2 else 0.0
                ref_t = start + timedelta(seconds=(i + _subsample(corr, i)) * period)
                pool.append(
                    {
                        "src": src,
                        "start": ref_t,
                        "score": float(corr[i]),
                        "corr": raw_corr if np.isfinite(raw_corr) else 0.0,
                        "rmse": rmse,
                        "overlap": int(overlap[i]),
                        "raw": raw[skip + i : skip + i + m].copy(),
                        "clip": clip,
                        "t0": t0,
                        "period": period,
                        "abs": ref_t.timestamp(),
                    }
                )
            start = stop + timedelta(seconds=period)
        searched.append(Searched(src.source, src.area, lo, hi + clip_span, total_offsets, period))

    if not searched:
        return Match("no_reference", "no_reference_in_range", nominal_hz, [], [], None)
    count, total, total_sq = stats
    if count < 2 or not pool:
        return Match("inconclusive", "weak_peak", nominal_hz, searched, [], None)
    mean = total / count
    std = float(np.sqrt(max(total_sq / count - mean * mean, 1e-12)))

    pool.sort(key=lambda p: (-p["score"], p["abs"]))
    chosen: list[dict] = []
    for p in pool:
        if all(abs(p["abs"] - q["abs"]) >= SEPARATION_SEC for q in chosen):
            chosen.append(p)
            if len(chosen) == TOP_K:
                break

    candidates = []
    for rank, p in enumerate(chosen, start=1):
        z = (float(_fisher(np.array([p["score"]]))[0]) - mean) / std
        others = [q["score"] for q in chosen if q is not p]
        margin = p["score"] - (max(others) if others else mean)
        conf = (
            _sigmoid((z - MATCH_Z) / 1.0)
            * _sigmoid((p["corr"] - MATCH_CORR) / 0.04)
            * _sigmoid((margin - 0.03) / 0.02)
        )
        # The clip's first sample is a frame centre; reference samples describe [t, t + period).
        start_utc = p["start"] + timedelta(seconds=p["period"] / 2.0)
        end_utc = start_utc + timedelta(seconds=(len(p["clip"]) - 1) * p["period"])
        candidates.append(
            Candidate(
                rank,
                start_utc,
                end_utc,
                p["src"].source,
                p["src"].area,
                p["corr"],
                p["rmse"],
                float(z),
                float(np.clip(conf, 0.0, 1.0)),
                p["overlap"],
                float(p["t0"]),
            )
        )

    best, best_p = candidates[0], chosen[0]
    matched = (
        best.z >= MATCH_Z
        and best.correlation >= MATCH_CORR
        and best.overlap * best_p["period"] >= MIN_OVERLAP_SEC
    )
    clip = best_p["clip"]
    overlay = Overlay(
        rank=1,
        offsets_sec=[float(best_p["t0"] + j * best_p["period"]) for j in range(len(clip))],
        enf_hz=[float(v) if np.isfinite(v) else None for v in clip],
        ref_hz=[float(v) if np.isfinite(v) else None for v in best_p["raw"]],
    )
    return Match(
        "matched" if matched else "inconclusive",
        None if matched else "weak_peak",
        nominal_hz,
        searched,
        candidates,
        overlay,
        best_start=best.start_utc,
    )


def match_segments(
    times: np.ndarray,
    freq: np.ndarray,
    frame_sec: float,
    nominal_hz: int,
    sources: list[RefSource],
    segments: list[tuple[float, float]],
    time_from: datetime | None = None,
    time_to: datetime | None = None,
) -> list[SegmentMatch]:
    """Match each stretch between suspected splices on its own.

    A spliced clip has no single true position in the reference, but each continuous piece does,
    and the jump between pieces' positions measures how much material was cut or repeated.
    Frames whose analysis window straddles a segment boundary are excluded.
    """
    if len(segments) < 2:
        return []
    long_enough = [s for s in segments if s[1] - s[0] >= MIN_SEGMENT_SEC]
    chosen = sorted(sorted(long_enough, key=lambda s: s[0] - s[1])[:MAX_SEGMENTS])
    half = frame_sec / 2.0
    out: list[SegmentMatch] = []
    prev: tuple[float, datetime] | None = None
    for start, end in chosen:
        sel = (times - half >= start) & (times + half <= end)
        if int(sel.sum()) < 2:
            out.append(SegmentMatch(start, end, "not_applicable", "clip_too_short", None, None))
            continue
        sub_t = times[sel]
        m = match_trace(sub_t, freq[sel], frame_sec, nominal_hz, sources, time_from, time_to)
        best = m.candidates[0] if m.candidates else None
        shift = None
        if m.status == "matched" and best is not None:
            first = float(sub_t[0])
            if prev is not None:
                elapsed = (best.start_utc - prev[1]).total_seconds()
                shift = round(elapsed - (first - prev[0]), 3)
            prev = (first, best.start_utc)
        out.append(SegmentMatch(start, end, m.status, m.reason, best, shift))
    return out
