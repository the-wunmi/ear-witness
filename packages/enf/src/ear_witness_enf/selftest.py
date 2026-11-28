"""In-memory end-to-end checks on synthetic recordings (`enf selftest`)."""

import time
from collections.abc import Callable

import numpy as np

from . import SCHEMA_VERSION, __version__, synth
from .analyze import Analysis, analyze_signal


def _run(s: synth.Synthetic, grid: str = "auto") -> Analysis:
    return analyze_signal(s.samples, s.rate, len(s.samples) / s.rate, grid)


def _rmse(a: Analysis, s: synth.Synthetic) -> float:
    t = a.track
    assert t is not None
    v = t.valid
    return float(np.sqrt(np.mean((t.freq_hz[v] - s.true_at(t.times_sec[v])) ** 2)))


def _check_50() -> tuple[bool, str]:
    s = synth.recording(90, 50, seed=1)
    a = _run(s)
    if a.grid.nominal_hz != 50 or not a.detected:
        return False, f"grid={a.grid.nominal_hz} detected={a.detected}"
    rmse = _rmse(a, s)
    return (
        rmse < 0.005 and a.grid.confidence >= 0.9,
        f"grid 50 Hz conf {a.grid.confidence:.2f}, RMSE {rmse * 1000:.2f} mHz",
    )


def _check_60() -> tuple[bool, str]:
    s = synth.recording(90, 60, seed=2)
    a = _run(s)
    if a.grid.nominal_hz != 60 or not a.detected:
        return False, f"grid={a.grid.nominal_hz} detected={a.detected}"
    rmse = _rmse(a, s)
    return (
        rmse < 0.005 and a.grid.confidence >= 0.9,
        f"grid 60 Hz conf {a.grid.confidence:.2f}, RMSE {rmse * 1000:.2f} mHz",
    )


def _check_noise() -> tuple[bool, str]:
    a = _run(synth.noise_only(90, seed=3))
    return (not a.detected and a.grid.nominal_hz is None), f"detected={a.detected} reason={a.no_enf_reason}"


def _check_clean_no_edits() -> tuple[bool, str]:
    a = _run(synth.recording(90, 50, seed=4))
    n = len(a.edits.events) if a.edits else -1
    return n == 0, f"{n} discontinuities on an unedited recording"


def _check_splice() -> tuple[bool, str]:
    s = synth.spliced(90, 47.3, 50, seed=5)
    a = _run(s)
    events = a.edits.events if a.edits else []
    if not events:
        return False, "no discontinuity found"
    err = min(abs(e.time_sec - 47.3) for e in events)
    return err <= 0.5 and len(
        events
    ) == 1, f"{len(events)} event(s), nearest {err:.2f} s from the true splice"


CHECKS: list[tuple[str, Callable[[], tuple[bool, str]]]] = [
    ("grid_50hz_and_trace", _check_50),
    ("grid_60hz_and_trace", _check_60),
    ("noise_is_no_enf", _check_noise),
    ("unedited_has_no_splices", _check_clean_no_edits),
    ("splice_located", _check_splice),
]


def run_selftest() -> dict:
    started = time.perf_counter()
    checks = []
    for name, fn in CHECKS:
        try:
            ok, detail = fn()
        except Exception as exc:  # a crashing check is a failed check, reported rather than raised
            ok, detail = False, f"{type(exc).__name__}: {exc}"
        checks.append({"name": name, "ok": bool(ok), "detail": detail})
    return {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "selftest",
        "engineVersion": __version__,
        "ok": all(c["ok"] for c in checks),
        "checks": checks,
        "timingMs": round((time.perf_counter() - started) * 1000.0, 1),
    }
