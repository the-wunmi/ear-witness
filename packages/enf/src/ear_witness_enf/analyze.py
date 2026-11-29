"""Orchestration: signal -> grid -> ENF trace -> quality -> edits, and the JSON contract builders."""

import base64
import json
import logging
import time
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import Path

import numpy as np

from . import SCHEMA_VERSION, __version__, edits, matcher, render
from .audio import load_wav
from .edits import EditsResult, detect_edits
from .errors import BadInputError
from .grid import MIN_COMBINED_SNR_DB, MIN_MARGIN_DB, GridDecision, detect_grid
from .matcher import Candidate, Match, match_segments, match_trace, not_applicable
from .refs import discover
from .tracker import FRAME_SNR_DB, Track, track_enf

log = logging.getLogger(__name__)

DETECT_VALID_RATIO = 0.5
DETECT_MEDIAN_SNR_DB = 11.0
# Consecutive valid frames of real ENF differ by a few mHz; peaks picked from noise jump around.
MAX_MEDIAN_STEP_HZ = 0.02
MAX_OFFSET_HZ = 0.6
MAX_STD_HZ = 0.2
CONSTANT_TONE_STD_HZ = 0.0005
SILENCE_RMS = 1e-6
MODEL_FLOOR_HZ = 0.001
CLIPPED_LIMIT = 0.25
# Hum-band image: +-0.2 Hz around nominal (at the fundamental), each column scaled to its own peak
# and clipped 16 dB below it, so the ridge reads the same in quiet and loud passages.
BAND_HALF_WIDTH_HZ = 0.2
BAND_ROWS = 40
BAND_RANGE_DB = 16.0
BAND_MAX_COLS = 1800


def thresholds_json() -> dict:
    """The decision constants this engine applies, published with every analysis."""
    return {
        "gridMinCombinedSnrDb": MIN_COMBINED_SNR_DB,
        "gridMinMarginDb": MIN_MARGIN_DB,
        "frameSnrDb": FRAME_SNR_DB,
        "phaseZ": edits.PHASE_Z,
        "phaseMinRad": edits.PHASE_MIN_RAD,
        "freqZ": edits.FREQ_Z,
        "freqMinStepHz": edits.FREQ_MIN_STEP_HZ,
        "editMinConfidence": edits.MIN_REPORT_CONFIDENCE,
        "matchZ": matcher.MATCH_Z,
        "matchCorrelation": matcher.MATCH_CORR,
        "matchMinOverlapSec": matcher.MIN_OVERLAP_SEC,
        "segmentMinSec": matcher.MIN_SEGMENT_SEC,
    }


def hum_band_json(a: "Analysis") -> dict | None:
    t = a.track
    if t is None or not a.detected or len(t.times_sec) == 0:
        return None
    k = t.dominant_harmonic
    band = next(b for b in t.bands if b.harmonic == k)
    # Rows are equal slices of the band at the fundamental scale (harmonic bins divided by k).
    edges = np.linspace(-BAND_HALF_WIDTH_HZ, BAND_HALF_WIDTH_HZ, BAND_ROWS + 1)
    rel = band.freqs_hz / k - t.nominal_hz
    which = np.digitize(rel, edges) - 1
    rows = np.zeros((BAND_ROWS, band.power.shape[0]))
    for r in range(BAND_ROWS):
        sel = which == r
        if sel.any():
            rows[r] = band.power[:, sel].mean(axis=1)
    stride = int(np.ceil(rows.shape[1] / BAND_MAX_COLS))
    if stride > 1:
        n = rows.shape[1] // stride * stride
        rows = rows[:, :n].reshape(BAND_ROWS, -1, stride).mean(axis=2)
    db = 10.0 * np.log10(np.maximum(rows, 1e-300))
    db -= db.max(axis=0, keepdims=True)
    level = np.clip(1.0 + db / BAND_RANGE_DB, 0.0, 1.0)
    data = np.round(level * 255).astype(np.uint8)
    return {
        "harmonic": k,
        "centerHz": t.nominal_hz,
        "halfWidthHz": BAND_HALF_WIDTH_HZ,
        "rows": BAND_ROWS,
        "cols": int(data.shape[1]),
        "t0Sec": _round(float(t.times_sec[0]) + (stride - 1) * t.hop_sec / 2.0, 4),
        "stepSec": _round(t.hop_sec * stride, 6),
        "rangeDb": BAND_RANGE_DB,
        "data": base64.b64encode(data.tobytes()).decode("ascii"),
    }


@dataclass
class Analysis:
    duration_sec: float
    grid: GridDecision
    track: Track | None
    detected: bool
    no_enf_reason: str | None
    frame_error_hz: float | None
    edits: EditsResult | None
    warnings: list[dict]


def _round(v: float | None, nd: int) -> float | None:
    if v is None or not np.isfinite(v):
        return None
    out = round(float(v), nd)
    return 0.0 if out == 0 else out


def _frame_error(track: Track) -> float:
    """1-sigma error of one frame: per-frame CRLB combined with the model floor.

    The floor covers the gap between a frame's window-averaged estimate and the grid's
    instantaneous value at the frame centre (real ENF moves a few mHz within 8 s).
    """
    crlb = float(np.sqrt(np.mean(np.square(track.sigma_hz[track.valid]))))
    return float(np.hypot(crlb, MODEL_FLOOR_HZ))


def analyze_signal(
    x: np.ndarray,
    rate: int,
    duration_sec: float,
    grid_requested: str = "auto",
    frame_sec: float = 8.0,
    hop_sec: float = 1.0,
    clipped_ratio: float = 0.0,
    original_rate: int | None = None,
) -> Analysis:
    warnings: list[dict] = []
    grid = detect_grid(x, rate, grid_requested)
    nominal = grid.nominal_hz
    rms = float(np.sqrt(np.mean(x * x)))

    if original_rate is not None and original_rate < 2 * (4 * 60 + 22):
        warnings.append(
            {
                "code": "harmonics_limited",
                "message": f"Sample rate {original_rate} Hz limits which hum harmonics can be measured.",
            }
        )
    if clipped_ratio > 0.01:
        warnings.append({"code": "clipping", "message": f"{clipped_ratio:.1%} of samples are at full scale."})
    if duration_sec < 60:
        warnings.append(
            {
                "code": "short_recording",
                "message": "Under a minute of audio: edit detection and time matching are weak.",
            }
        )
    if grid_requested != "auto" and grid.confidence < 0.5:
        warnings.append(
            {
                "code": "forced_grid_weak",
                "message": f"The requested {grid_requested} Hz grid shows little hum energy.",
            }
        )
    elif grid_requested == "auto" and nominal is not None and grid.confidence < 0.7:
        warnings.append(
            {"code": "grid_uncertain", "message": "The 50/60 Hz decision rests on a small margin."}
        )

    def none(reason: str, track: Track | None = None) -> Analysis:
        return Analysis(duration_sec, grid, track, False, reason, None, None, warnings)

    if rms < SILENCE_RMS or clipped_ratio > CLIPPED_LIMIT:
        return none("silent_or_clipped")
    if nominal is None:
        strongest = max(c.combined_snr_db for c in grid.candidates)
        return none("no_hum" if strongest < MIN_COMBINED_SNR_DB else "not_mains_like")
    if duration_sec < frame_sec:
        return none("too_short")

    track = track_enf(x, rate, nominal, frame_sec, hop_sec)
    if len(track.times_sec) == 0:
        return none("too_short")
    valid = track.valid
    ratio = float(valid.mean())
    median_snr = float(np.median(track.snr_db))
    chosen = next(c for c in grid.candidates if c.nominal_hz == nominal)
    if (
        grid_requested != "auto"
        and chosen.combined_snr_db < MIN_COMBINED_SNR_DB
        and ratio < DETECT_VALID_RATIO
    ):
        return none("no_hum", track)
    if ratio < DETECT_VALID_RATIO or median_snr < DETECT_MEDIAN_SNR_DB:
        return none("low_snr", track)
    f = track.freq_hz[valid]
    steps = np.abs(np.diff(track.freq_hz))
    steps = steps[np.isfinite(steps)]
    if steps.size and float(np.median(steps)) > MAX_MEDIAN_STEP_HZ:
        return none("low_snr", track)
    if abs(float(np.mean(f)) - nominal) > MAX_OFFSET_HZ or float(np.std(f)) > MAX_STD_HZ:
        return none("not_mains_like", track)
    # Averaging over ~15 s removes estimation noise; a real grid still wanders by several mHz.
    smooth = np.convolve(f, np.ones(15) / 15, mode="valid") if len(f) >= 30 else f
    if duration_sec >= 60 and float(np.std(smooth)) < CONSTANT_TONE_STD_HZ:
        return none("not_mains_like", track)

    if ratio < 0.8:
        warnings.append(
            {"code": "partial_trace", "message": f"Only {ratio:.0%} of frames carry a reliable hum estimate."}
        )
    frame_error = _frame_error(track)
    edits = detect_edits(track, x, rate, duration_sec, frame_error)
    return Analysis(duration_sec, grid, track, True, None, frame_error, edits, warnings)


def _grid_json(g: GridDecision) -> dict:
    return {
        "nominalHz": g.nominal_hz,
        "requested": g.requested,
        "confidence": _round(g.confidence, 4),
        "candidates": [
            {
                "nominalHz": c.nominal_hz,
                "combinedSnrDb": _round(c.combined_snr_db, 2),
                "harmonics": [
                    {"harmonic": h.harmonic, "freqHz": h.freq_hz, "snrDb": _round(h.snr_db, 2)}
                    for h in c.harmonics
                ],
            }
            for c in g.candidates
        ],
        "dominantHarmonic": g.dominant_harmonic,
    }


def _enf_json(a: Analysis, frame_sec: float, hop_sec: float) -> dict:
    t = a.track
    nominal = a.grid.nominal_hz
    if t is None:
        return {
            "detected": False,
            "noEnfReason": a.no_enf_reason,
            "nominalHz": nominal,
            "harmonicsUsed": [],
            "frameSec": frame_sec,
            "hopSec": hop_sec,
            "timesSec": [],
            "freqHz": [],
            "snrDb": [],
            "stats": None,
        }
    snr = np.clip(np.nan_to_num(t.snr_db, nan=-100.0, neginf=-100.0, posinf=200.0), -100.0, 200.0)
    stats = None
    used: list[int] = []
    freq: list[float | None] = [None] * len(t.times_sec)
    if a.detected:
        v = t.valid
        f = t.freq_hz[v]
        stats = {
            "meanHz": _round(np.mean(f), 6),
            "stdHz": _round(np.std(f), 6),
            "minHz": _round(np.min(f), 6),
            "maxHz": _round(np.max(f), 6),
            "medianSnrDb": _round(np.median(snr[v]), 2),
            "validFrameRatio": _round(v.mean(), 4),
        }
        used = [k for k, share in t.harmonic_usage.items() if share >= 0.1]
        freq = [_round(x, 6) for x in t.freq_hz]
    return {
        "detected": a.detected,
        "noEnfReason": a.no_enf_reason,
        "nominalHz": nominal,
        "harmonicsUsed": used,
        "frameSec": _round(t.frame_sec, 6),
        "hopSec": _round(t.hop_sec, 6),
        "timesSec": [_round(x, 4) for x in t.times_sec],
        "freqHz": freq,
        "snrDb": [_round(x, 2) for x in snr],
        "stats": stats,
    }


def _sigmoid(x: float) -> float:
    return float(1.0 / (1.0 + np.exp(-x)))


def _quality_json(a: Analysis) -> dict:
    t = a.track
    ratio = float(t.valid.mean()) if t is not None and len(t.times_sec) else 0.0
    median_snr = float(np.median(t.snr_db)) if t is not None and len(t.times_sec) else None
    if a.detected and t is not None:
        score = ratio * _sigmoid((float(np.median(t.snr_db[t.valid])) - 14.0) / 3.0)
        rating = "good" if score >= 0.7 else "fair" if score >= 0.4 else "poor"
    else:
        score, rating = 0.0, "none"
    return {
        "rating": rating,
        "score": _round(score, 4),
        "medianSnrDb": _round(median_snr, 2) if median_snr is not None else None,
        "validFrameRatio": _round(ratio, 4),
        "durationSec": _round(a.duration_sec, 3),
        "frameErrorHz": _round(a.frame_error_hz, 6),
        "warnings": a.warnings,
    }


def _edits_json(a: Analysis) -> dict:
    if not a.detected or a.edits is None:
        return {"status": "not_assessed", "discontinuities": [], "segments": [], "largestPhaseStep": None}
    largest = a.edits.largest_phase_step
    return {
        "status": a.edits.status,
        "largestPhaseStep": None
        if largest is None
        else {
            "timeSec": _round(largest.time_sec, 2),
            "phaseJumpRad": _round(largest.phase_rad, 4),
            "zScore": _round(largest.z, 2),
        },
        "discontinuities": [
            {
                "timeSec": _round(e.time_sec, 2),
                "kind": e.kind,
                "magnitudeHz": _round(e.magnitude_hz, 6),
                "phaseJumpRad": _round(e.phase_rad, 4),
                "gapSec": _round(e.gap_sec, 2),
                "zScore": _round(e.z, 2),
                "confidence": _round(e.confidence, 4),
            }
            for e in a.edits.events
        ],
        "segments": [
            {"startSec": _round(s, 2), "endSec": _round(e, 2), "meanHz": _round(m, 6)}
            for s, e, m in a.edits.segments
        ],
    }


def iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + f"{t.microsecond // 1000:03d}Z"


def _candidate_json(c: Candidate) -> dict:
    return {
        "rank": c.rank,
        "startUtc": iso(c.start_utc),
        "endUtc": iso(c.end_utc),
        "source": c.source,
        "area": c.area,
        "correlation": _round(c.correlation, 5),
        "rmseHz": _round(c.rmse_hz, 6),
        "zScore": _round(c.z, 3),
        "confidence": _round(c.confidence, 4),
        "alignSec": _round(c.align_sec, 4),
    }


def match_json(m: Match) -> dict:
    return {
        "status": m.status,
        "reason": m.reason,
        "nominalHz": m.nominal_hz,
        "searched": [
            {
                "source": s.source,
                "area": s.area,
                "startUtc": iso(s.start_utc),
                "endUtc": iso(s.end_utc),
                "offsets": s.offsets,
                "periodSec": s.period_sec,
            }
            for s in m.searched
        ],
        "candidates": [_candidate_json(c) for c in m.candidates],
        "overlay": None
        if m.overlay is None
        else {
            "candidateRank": m.overlay.rank,
            "offsetsSec": [_round(v, 4) for v in m.overlay.offsets_sec],
            "enfHz": [_round(v, 6) for v in m.overlay.enf_hz],
            "refHz": [_round(v, 6) for v in m.overlay.ref_hz],
        },
        "segments": [
            {
                "startSec": _round(g.start_sec, 2),
                "endSec": _round(g.end_sec, 2),
                "status": g.status,
                "reason": g.reason,
                "candidate": None if g.candidate is None else _candidate_json(g.candidate),
                "shiftSec": _round(g.shift_sec, 3),
            }
            for g in m.segments
        ],
    }


def run_match(
    times: np.ndarray,
    freq: np.ndarray,
    frame_sec: float,
    detected: bool,
    nominal: int | None,
    refs_dir: Path,
    time_from: datetime | None,
    time_to: datetime | None,
    segments: list[tuple[float, float]],
) -> Match:
    if nominal is None:
        return not_applicable("grid_unknown", None)
    if not detected:
        return not_applicable("no_enf", nominal)
    sources = discover(refs_dir)
    whole = match_trace(times, freq, frame_sec, nominal, sources, time_from, time_to)
    if whole.status in ("not_applicable", "no_reference"):
        return whole
    pieces = match_segments(times, freq, frame_sec, nominal, sources, segments, time_from, time_to)
    return replace(whole, segments=pieces)


def _artifact(kind: str, file: str, size: tuple[int, int]) -> dict:
    return {"kind": kind, "file": file, "mime": "image/png", "width": size[0], "height": size[1]}


def write_json(path: Path, doc: dict) -> str:
    text = json.dumps(doc, allow_nan=False, separators=(",", ":"))
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text)
    tmp.replace(path)
    return text


def run_analyze(
    wav: Path,
    out: Path,
    grid_requested: str = "auto",
    frame_sec: float = 8.0,
    hop_sec: float = 1.0,
    refs_dir: Path | None = None,
    time_from: datetime | None = None,
    time_to: datetime | None = None,
) -> dict:
    started = time.perf_counter()
    audio = load_wav(wav)
    a = analyze_signal(
        audio.samples,
        audio.rate,
        audio.duration_sec,
        grid_requested,
        frame_sec,
        hop_sec,
        audio.clipped_ratio,
        audio.original_rate,
    )
    out.mkdir(parents=True, exist_ok=True)
    artifacts = [
        _artifact(
            "spectrogram",
            "spectrogram.png",
            render.spectrogram_png(
                out / "spectrogram.png",
                audio.samples,
                audio.rate,
                a.track,
                a.grid.nominal_hz,
                a.detected,
                a.edits,
            ),
        ),
        _artifact(
            "enf_curve",
            "enf_curve.png",
            render.enf_curve_png(
                out / "enf_curve.png",
                audio.samples,
                audio.rate,
                a.track,
                a.detected,
                a.no_enf_reason,
                a.frame_error_hz,
                a.edits,
            ),
        ),
    ]
    enf = _enf_json(a, frame_sec, hop_sec)
    if refs_dir is None:
        match = not_applicable("not_requested", a.grid.nominal_hz)
    else:
        times = a.track.times_sec if a.track is not None else np.empty(0)
        freq = a.track.freq_hz if a.track is not None else np.empty(0)
        cuts = [(s, e) for s, e, _ in a.edits.segments] if a.edits is not None else []
        match = run_match(
            times, freq, enf["frameSec"], a.detected, a.grid.nominal_hz, refs_dir, time_from, time_to, cuts
        )
        size = render.match_overlay_png(out / "match_overlay.png", match)
        if size is not None:
            artifacts.append(_artifact("match_overlay", "match_overlay.png", size))
    harmonics = a.track.harmonics if a.track is not None else [1, 2, 3, 4]
    doc = {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "analyze",
        "engineVersion": __version__,
        "input": {
            "file": wav.name,
            "sampleRate": audio.original_rate,
            "durationSec": _round(audio.duration_sec, 3),
            "samples": audio.original_samples,
        },
        "params": {
            "frameSec": frame_sec,
            "hopSec": hop_sec,
            "gridRequested": grid_requested,
            "harmonics": harmonics,
        },
        "grid": _grid_json(a.grid),
        "enf": enf,
        "quality": _quality_json(a),
        "edits": _edits_json(a),
        "match": match_json(match),
        "humBand": hum_band_json(a),
        "thresholds": thresholds_json(),
        "artifacts": artifacts,
        "timingMs": _round((time.perf_counter() - started) * 1000.0, 1),
    }
    write_json(out / "analysis.json", doc)
    log.info(
        "analyzed %s: grid=%s enf=%s edits=%s match=%s in %.0f ms",
        wav.name,
        a.grid.nominal_hz,
        a.detected,
        doc["edits"]["status"],
        match.status,
        doc["timingMs"],
    )
    return doc


def run_match_command(
    analysis_path: Path, refs_dir: Path, out: Path, time_from: datetime | None, time_to: datetime | None
) -> dict:
    started = time.perf_counter()
    try:
        doc = json.loads(analysis_path.read_text())
        enf = doc["enf"]
        times = np.array(enf["timesSec"], dtype=float)
        freq = np.array([np.nan if v is None else v for v in enf["freqHz"]], dtype=float)
        frame_sec = float(enf["frameSec"])
        detected = bool(enf["detected"])
        nominal = doc["grid"]["nominalHz"]
        cuts = [(float(g["startSec"]), float(g["endSec"])) for g in doc["edits"]["segments"]]
        if doc.get("kind") != "analyze" or len(times) != len(freq):
            raise ValueError("not an analyze result")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise BadInputError("bad_input", f"cannot read analysis file: {exc}") from exc
    match = run_match(times, freq, frame_sec, detected, nominal, refs_dir, time_from, time_to, cuts)
    out.mkdir(parents=True, exist_ok=True)
    artifacts = []
    size = render.match_overlay_png(out / "match_overlay.png", match)
    if size is not None:
        artifacts.append(_artifact("match_overlay", "match_overlay.png", size))
    result = {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "match",
        "engineVersion": __version__,
        "match": match_json(match),
        "artifacts": artifacts,
        "timingMs": _round((time.perf_counter() - started) * 1000.0, 1),
    }
    write_json(out / "match.json", result)
    return result
