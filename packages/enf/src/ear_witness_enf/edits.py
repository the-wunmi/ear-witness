"""Splice detection: abrupt frequency steps, phase discontinuities and gaps in the ENF trace."""

import itertools
from dataclasses import dataclass

import numpy as np

from .tracker import FRAME_SNR_DB, Track

MERGE_SEC = 2.0
MIN_SEGMENT_SEC = 4.0
GAP_MIN_SEC = 3.0
GAP_TRACE_MIN_VALID = 0.85
GAP_MAX_SNR_DB = FRAME_SNR_DB - 2.0
GAP_HALF_CONF_SEC = 8.0
MIN_REPORT_CONFIDENCE = 0.5
FREQ_Z = 6.0
FREQ_MIN_STEP_HZ = 0.008
PHASE_Z = 10.0
PHASE_MIN_RAD = 0.5
BASEBAND_RATE = 10
PHASE_WINDOW_SEC = 3.0
# Looser first-pass screen; candidates are confirmed after re-fitting the trace around them.
PHASE_SCREEN_Z = 4.0
PHASE_SCREEN_RAD = 0.25
COHERENT_RATIO = 0.5


@dataclass
class Event:
    time_sec: float
    kind: str
    magnitude_hz: float | None
    phase_rad: float | None
    gap_sec: float | None
    z: float | None
    confidence: float


@dataclass
class Screen:
    """The largest phase step anywhere in the trace, reported so a clean result shows its margin."""

    time_sec: float
    phase_rad: float
    z: float


@dataclass
class EditsResult:
    status: str
    events: list[Event]
    segments: list[tuple[float, float, float | None]]
    largest_phase_step: Screen | None = None


def _sigmoid(x: float) -> float:
    return float(1.0 / (1.0 + np.exp(-x)))


def _robust_z(values: np.ndarray) -> tuple[np.ndarray, float, float]:
    med = float(np.median(values))
    mad = float(np.median(np.abs(values - med))) * 1.4826
    scale = max(mad, 1e-12)
    return (values - med) / scale, med, scale


def _local_maxima(score: np.ndarray, mask: np.ndarray, radius: int) -> list[int]:
    """Indices where score is maximal within +-radius among masked samples, highest first."""
    idx = np.flatnonzero(mask)
    order = idx[np.argsort(-score[idx], kind="stable")]
    taken = np.zeros(len(score), dtype=bool)
    peaks = []
    for i in order:
        if taken[max(0, i - radius) : i + radius + 1].any():
            continue
        peaks.append(int(i))
        taken[i] = True
    return peaks


def frequency_jumps(track: Track, frame_error_hz: float) -> list[Event]:
    """Robust z-score of the frequency change across one frame length (independent frames)."""
    lag = max(1, round(track.frame_sec / track.hop_sec))
    # Frames straddling a splice often lose coherence; bridge such short dropouts so the step
    # still shows up between the reliable frames on either side.
    f = track.freq_hz.copy()
    valid = np.isfinite(f)
    if valid.sum() >= 2:
        short = ~valid & ~_long_invalid_runs(valid, round(GAP_MIN_SEC / track.hop_sec))
        inner = (np.arange(len(f)) > np.flatnonzero(valid)[0]) & (
            np.arange(len(f)) < np.flatnonzero(valid)[-1]
        )
        fill = short & inner
        f[fill] = np.interp(track.times_sec[fill], track.times_sec[valid], f[valid])
    if len(f) <= lag:
        return []
    d = f[lag:] - f[:-lag]
    ok = np.isfinite(d)
    if ok.sum() < 10:
        return []
    z = np.zeros_like(d)
    z[ok], _, _ = _robust_z(d[ok])
    floor = max(FREQ_MIN_STEP_HZ, 4.0 * np.sqrt(2.0) * frame_error_hz)
    mask = ok & (np.abs(z) > FREQ_Z) & (np.abs(np.nan_to_num(d)) > floor)
    events = []
    for i in _local_maxima(np.abs(z), mask, lag):
        # A splice shifts the level for good; a stray noisy frame does not. Confirm with medians of
        # one frame length on either side of the transition.
        left = f[max(0, i - lag + 1) : i + 1]
        right = f[i + lag : i + 2 * lag]
        left, right = left[np.isfinite(left)], right[np.isfinite(right)]
        if len(left) < lag // 2 or len(right) < lag // 2:
            continue
        level = float(np.median(right) - np.median(left))
        if np.sign(level) != np.sign(d[i]) or abs(level) < max(floor, 0.6 * abs(d[i])):
            continue
        t = float((track.times_sec[i] + track.times_sec[i + lag]) / 2.0)
        conf = _sigmoid((abs(z[i]) - FREQ_Z - 2.0) / 1.5) * _sigmoid((abs(level) / floor - 1.5) / 0.3)
        events.append(Event(t, "frequency_jump", level, None, None, float(abs(z[i])), conf))
    return events


def _baseband(
    x: np.ndarray, rate: int, f_of_t, k: int, t_lo: float = 0.0, t_hi: float | None = None
) -> tuple[np.ndarray, np.ndarray]:
    """Demodulate harmonic k with the phase predicted by f_of_t, low-passed to BASEBAND_RATE."""
    i0 = max(0, int(t_lo * rate))
    i1 = len(x) if t_hi is None else min(len(x), int(np.ceil(t_hi * rate)))
    t = np.arange(i0, i1) / rate
    psi = 2.0 * np.pi * np.cumsum(f_of_t(t) * k) / rate
    z = x[i0:i1] * np.exp(-1j * psi)
    # A 0.1 s boxcar nulls every multiple of 10 Hz, removing the other harmonics of either grid.
    box = max(1, round(0.1 * rate))
    c = np.concatenate([[0.0], np.cumsum(z)])
    smooth = (c[box:] - c[:-box]) / box
    step = max(1, rate // BASEBAND_RATE)
    bb = smooth[::step]
    tb = (i0 + np.arange(len(bb)) * step + box / 2.0) / rate
    return tb, bb


def _theta(bb: np.ndarray, w: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Phase difference and vector distance between the mean baseband of the w samples after
    and before each centre, and whether both sides carry the hum."""
    cb = np.concatenate([[0.0], np.cumsum(bb)])
    centers = np.arange(w, len(bb) - w + 1)
    left = cb[centers] - cb[centers - w]
    right = cb[centers + w] - cb[centers]
    # Phase is only meaningful where the hum is present on both sides.
    weaker = np.minimum(np.abs(left), np.abs(right))
    coherent = weaker >= COHERENT_RATIO * np.median(np.abs(left))
    return centers, np.abs(np.angle(right * np.conj(left))), np.abs(right - left), coherent


def _refine(track: Track, x: np.ndarray, rate: int, tc: float) -> tuple[float, float]:
    """Re-measure a candidate phase jump with the trace re-fitted on each side.

    Frames that straddle a splice mix two phases, which bends their frequency estimates and
    under-states the jump. Those frames are dropped and each side is predicted only from its
    own frames, then the jump is re-measured within +-1 s of the first estimate.
    """
    valid = track.valid
    t, f = track.times_sec, track.freq_hz
    clean = valid & (np.abs(t - tc) >= track.frame_sec / 2.0 + track.hop_sec)
    left, right = clean & (t < tc), clean & (t > tc)
    if not left.any() or not right.any():
        return tc, 0.0

    def f_of_t(ts: np.ndarray) -> np.ndarray:
        return np.where(ts < tc, np.interp(ts, t[left], f[left]), np.interp(ts, t[right], f[right]))

    w = round(PHASE_WINDOW_SEC * BASEBAND_RATE)
    tb, bb = _baseband(
        x, rate, f_of_t, track.dominant_harmonic, tc - PHASE_WINDOW_SEC - 1.0, tc + PHASE_WINDOW_SEC + 1.0
    )
    centers, theta, dist, _ = _theta(bb, w)
    near = np.abs(tb[centers] - tc) <= 1.0
    if not near.any():
        return tc, 0.0
    # The vector distance peaks sharply at the splice even for jumps near pi, where the phase
    # difference itself plateaus.
    j = int(np.argmax(np.where(near, dist, -1.0)))
    return float(tb[centers[j]]), float(theta[j])


def phase_jumps(track: Track, x: np.ndarray, rate: int) -> tuple[list[Event], Screen | None]:
    """Phase continuity of the dominant harmonic.

    The signal is demodulated with the phase predicted by the ENF trace itself, so a continuous
    recording leaves a near-constant baseband phase. The phase difference between the mean
    baseband vector just before and just after each instant peaks at a splice.
    """
    valid = track.valid
    if valid.sum() < 10:
        return [], None
    t_valid, f_valid = track.times_sec[valid], track.freq_hz[valid]
    tb, bb = _baseband(x, rate, lambda ts: np.interp(ts, t_valid, f_valid), track.dominant_harmonic)
    w = round(PHASE_WINDOW_SEC * BASEBAND_RATE)
    if len(bb) < 2 * w + 10:
        return [], None
    centers, theta, _, coherent = _theta(bb, w)
    tc = tb[centers]

    first, last = t_valid[0], t_valid[-1]
    # Before the first and after the last frame centre the predicted phase is extrapolated.
    inside = coherent & (tc - PHASE_WINDOW_SEC >= first) & (tc + PHASE_WINDOW_SEC <= last)
    # Across a long gap the predicted phase is interpolated and drifts, so skip those instants.
    # Dropouts up to two frame lengths are expected right at a splice, where the frames that
    # straddle it lose coherence.
    reliable = ~_long_invalid_runs(valid, round(2 * track.frame_sec / track.hop_sec) + 1)
    for offset in (-PHASE_WINDOW_SEC, 0.0, PHASE_WINDOW_SEC):
        inside &= np.interp(tc + offset, track.times_sec, reliable.astype(float)) > 0.99
    if inside.sum() < 10:
        return [], None
    zs = np.zeros_like(theta)
    zs[inside], med, scale = _robust_z(theta[inside])
    top = int(np.argmax(np.where(inside, theta, -1.0)))
    largest = Screen(float(tc[top]), float(theta[top]), float(zs[top]))
    screen = inside & (zs > PHASE_SCREEN_Z) & (theta > PHASE_SCREEN_RAD)
    events = []
    for i in _local_maxima(theta, screen, round(MERGE_SEC * BASEBAND_RATE)):
        when, jump = _refine(track, x, rate, float(tc[i]))
        # Candidates come strongest first; a weaker one that refines onto the same splice is a duplicate.
        if any(abs(when - e.time_sec) <= MERGE_SEC for e in events):
            continue
        z = (jump - med) / scale
        if z <= PHASE_Z or jump <= PHASE_MIN_RAD:
            continue
        conf = _sigmoid((z - PHASE_Z - 3.0) / 3.0) * _sigmoid((jump - PHASE_MIN_RAD - 0.2) / 0.1)
        events.append(Event(when, "phase_jump", None, jump, None, float(z), conf))
    return events, largest


def _long_invalid_runs(valid: np.ndarray, min_len: int) -> np.ndarray:
    out = np.zeros(len(valid), dtype=bool)
    i = 0
    while i < len(valid):
        if valid[i]:
            i += 1
            continue
        j = i
        while j < len(valid) and not valid[j]:
            j += 1
        if j - i >= min_len:
            out[i:j] = True
        i = j
    return out


def gaps(track: Track) -> list[Event]:
    """Stretches where the hum vanishes inside an otherwise solid trace.

    In a weak trace dropouts are just noise, so gaps are only judged when most frames are valid.
    """
    valid = track.valid
    if valid.sum() == 0 or valid.mean() < GAP_TRACE_MIN_VALID:
        return []
    first, last = np.flatnonzero(valid)[[0, -1]]
    events = []
    i = first
    while i <= last:
        if valid[i]:
            i += 1
            continue
        j = i
        while j <= last and not valid[j]:
            j += 1
        length = (j - i) * track.hop_sec
        # A real dropout sits near the noise floor; frames just under the threshold are a weak trace.
        if length >= GAP_MIN_SEC and float(np.median(track.snr_db[i:j])) < GAP_MAX_SNR_DB:
            conf = _sigmoid((length - GAP_HALF_CONF_SEC) / 1.5)
            events.append(Event(float(track.times_sec[i]), "gap", None, None, float(length), None, conf))
        i = j
    return events


def _merge(events: list[Event], frame_sec: float) -> list[Event]:
    """Collapse events that describe one splice; a phase event gives the most precise time.

    Phase events are placed within a fraction of a second, frequency steps only to within about
    half a frame, so a frequency step merges with anything within half a frame of it.
    """
    events = sorted(events, key=lambda e: e.time_sec)
    merged: list[list[Event]] = []
    for e in events:
        if merged:
            prev = merged[-1][-1]
            reach = MERGE_SEC
            if "frequency_jump" in (e.kind, prev.kind):
                reach = max(MERGE_SEC, frame_sec / 2.0 + 1.0)
            if e.time_sec - prev.time_sec <= reach:
                merged[-1].append(e)
                continue
        merged.append([e])
    out = []
    for group in merged:
        if len(group) == 1:
            out.append(group[0])
            continue
        freq = max((e for e in group if e.kind == "frequency_jump"), key=lambda e: e.confidence, default=None)
        phase = max((e for e in group if e.kind == "phase_jump"), key=lambda e: e.confidence, default=None)
        best = max(group, key=lambda e: e.confidence)
        time = phase.time_sec if phase else best.time_sec
        kind = "frequency_jump" if freq and freq.confidence >= 0.5 else best.kind
        confidence = (
            1.0 - float(np.prod([1.0 - e.confidence for e in (freq, phase) if e]))
            if (freq and phase)
            else best.confidence
        )
        out.append(
            Event(
                time,
                kind,
                freq.magnitude_hz if freq else None,
                phase.phase_rad if phase else None,
                None,
                max(e.z or 0.0 for e in group),
                confidence,
            )
        )
    return out


def detect_edits(
    track: Track, x: np.ndarray, rate: int, duration: float, frame_error_hz: float
) -> EditsResult:
    events = frequency_jumps(track, frame_error_hz)
    phase_events, largest = phase_jumps(track, x, rate)
    events += phase_events
    events = _merge(events, track.frame_sec)
    for g in gaps(track):
        # A dropout right at a detected splice is the splice itself, not a separate finding.
        assert g.gap_sec is not None
        if not any(
            g.time_sec - MERGE_SEC <= e.time_sec <= g.time_sec + g.gap_sec + MERGE_SEC for e in events
        ):
            events.append(g)
    edge = MIN_SEGMENT_SEC
    events = [
        e for e in events if edge <= e.time_sec <= duration - edge and e.confidence >= MIN_REPORT_CONFIDENCE
    ]
    events.sort(key=lambda e: (-e.confidence, e.time_sec))
    kept: list[Event] = []
    for e in events:
        if all(abs(e.time_sec - k.time_sec) >= MIN_SEGMENT_SEC for k in kept):
            kept.append(e)
    kept.sort(key=lambda e: e.time_sec)

    bounds = [0.0]
    for e in kept:
        bounds.append(e.time_sec)
        if e.gap_sec:
            bounds.append(min(duration, e.time_sec + e.gap_sec))
    bounds.append(duration)
    segments = []
    for a, b in itertools.pairwise(bounds):
        if b - a <= 0:
            continue
        sel = track.valid & (track.times_sec >= a) & (track.times_sec < b)
        mean = float(np.mean(track.freq_hz[sel])) if sel.any() else None
        segments.append((a, b, mean))
    return EditsResult("suspected_edits" if kept else "no_edits_found", kept, segments, largest)
