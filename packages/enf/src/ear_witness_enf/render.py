"""Evidence PNGs: hum-band spectrogram with the ENF line, ENF curve, reference overlay."""

import os
from datetime import datetime, timedelta
from pathlib import Path

os.environ.setdefault("MPLBACKEND", "Agg")

import matplotlib as mpl

mpl.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.figure import Figure
from scipy import signal

from .edits import EditsResult
from .matcher import Match
from .tracker import FRAME_SNR_DB, Track

# Paper palette shared with the web report: one blue ink for the measured signal, vermilion for cuts.
BG = "#F4F1EA"
PANEL = "#F4F1EA"
INK = "#1A1A18"
MUTED = "#4A4740"
GRIDLINE = "#DDD7CA"
TRACE = "#1F3F73"
REF = "#7A7466"
SPLICE = "#A8321F"
CMAP = "cividis"
DPI = 100
SIZE = (12.0, 5.0)

STYLE = {
    "figure.facecolor": BG,
    "axes.facecolor": PANEL,
    "axes.edgecolor": GRIDLINE,
    "axes.labelcolor": MUTED,
    "axes.titlecolor": INK,
    "axes.titlesize": 11,
    "axes.titleweight": "bold",
    "axes.titlelocation": "left",
    "axes.labelsize": 9,
    "xtick.color": MUTED,
    "ytick.color": MUTED,
    "xtick.labelsize": 8,
    "ytick.labelsize": 8,
    "grid.color": GRIDLINE,
    "grid.linewidth": 0.6,
    "font.family": "DejaVu Sans",
    "legend.frameon": False,
    "legend.fontsize": 8,
    "legend.labelcolor": INK,
    "svg.hashsalt": "ear-witness",
}

ORDINAL = {1: "fundamental", 2: "2nd harmonic", 3: "3rd harmonic", 4: "4th harmonic"}


def _save(fig: Figure, path: Path) -> tuple[int, int]:
    fig.savefig(path, dpi=DPI, facecolor=BG, metadata={"Software": None})
    plt.close(fig)
    w, h = fig.get_size_inches() * DPI
    return round(w), round(h)


def _mark_events(ax, edits: EditsResult | None) -> None:
    if edits is None:
        return
    for e in edits.events:
        if e.kind == "gap" and e.gap_sec:
            ax.axvspan(e.time_sec, e.time_sec + e.gap_sec, color=SPLICE, alpha=0.12, lw=0)
        else:
            ax.axvline(e.time_sec, color=SPLICE, lw=1.2, ls="--", alpha=0.9)


def spectrogram_png(
    path: Path,
    x: np.ndarray,
    rate: int,
    track: Track | None,
    nominal_hz: int | None,
    detected: bool,
    edits: EditsResult | None,
) -> tuple[int, int]:
    with mpl.rc_context(STYLE):
        fig, ax = plt.subplots(figsize=SIZE)
        fig.subplots_adjust(left=0.07, right=0.98, top=0.88, bottom=0.12)
        if track is not None and nominal_hz is not None and len(track.times_sec) > 0:
            band = next(b for b in track.bands if b.harmonic == track.dominant_harmonic)
            power = band.power
            stride = max(1, power.shape[1] // 400)
            freqs = band.freqs_hz[::stride]
            db = 10.0 * np.log10(np.maximum(power[:, ::stride], 1e-300)).T
            lo, hi = np.percentile(db, [5, 99.7])
            half_hop = track.hop_sec / 2
            ax.imshow(
                db,
                aspect="auto",
                origin="lower",
                cmap=CMAP,
                vmin=lo,
                vmax=hi,
                interpolation="nearest",
                extent=(track.times_sec[0] - half_hop, track.times_sec[-1] + half_hop, freqs[0], freqs[-1]),
            )
            k = track.dominant_harmonic
            if detected:
                ax.plot(track.times_sec, track.freq_hz * k, color=TRACE, lw=1.2, label="extracted ENF")
                ax.legend(loc="upper right")
                # Zoom onto the wander of the line; the full band hides mHz-scale movement.
                lo_f = float(np.nanmin(track.freq_hz)) * k - 0.25 * k
                hi_f = float(np.nanmax(track.freq_hz)) * k + 0.25 * k
                ax.set_ylim(max(lo_f, freqs[0]), min(hi_f, freqs[-1]))
            ax.axhline(k * nominal_hz, color=INK, lw=0.6, ls=":", alpha=0.6)
            ax.set_title(f"Hum band around {k * nominal_hz} Hz ({ORDINAL[k]} of {nominal_hz} Hz)")
            ax.set_ylabel("frequency (Hz)")
        else:
            # 1 Hz bins keep one image row per bin at this size, so the bands do not alias.
            nper = min(len(x), rate)
            f, t, sxx = signal.spectrogram(x, fs=rate, window="hann", nperseg=nper, noverlap=nper // 2)
            sel = (f >= 40) & (f <= min(260, rate / 2))
            db = 10.0 * np.log10(np.maximum(sxx[sel], 1e-300))
            lo, hi = np.percentile(db, [5, 99.7])
            ax.imshow(
                db,
                aspect="auto",
                origin="lower",
                cmap=CMAP,
                vmin=lo,
                vmax=hi,
                interpolation="nearest",
                extent=(float(t[0]), float(t[-1]), float(f[sel][0]), float(f[sel][-1])),
            )
            for g, style, color in ((50, "--", REF), (60, ":", TRACE)):
                for k in range(1, 5):
                    if k * g <= f[sel][-1]:
                        ax.axhline(k * g, color=color, lw=1.2, ls=style, alpha=0.95, zorder=3)
            ax.set_title("Mains bands 40-260 Hz: dashed = 50 Hz family, dotted = 60 Hz family (no hum found)")
            ax.set_ylabel("frequency (Hz)")
        _mark_events(ax, edits)
        ax.set_xlabel("time (s)")
        return _save(fig, path)


def enf_curve_png(
    path: Path,
    x: np.ndarray,
    rate: int,
    track: Track | None,
    detected: bool,
    no_enf_reason: str | None,
    frame_error_hz: float | None,
    edits: EditsResult | None,
) -> tuple[int, int]:
    if track is None or len(track.times_sec) == 0:
        return _spectrum_png(path, x, rate, no_enf_reason)
    with mpl.rc_context(STYLE):
        fig, (top, bottom) = plt.subplots(
            2, 1, figsize=SIZE, sharex=True, gridspec_kw={"height_ratios": [3, 1.2], "hspace": 0.12}
        )
        fig.subplots_adjust(left=0.08, right=0.98, top=0.9, bottom=0.12)
        t = track.times_sec
        if detected:
            f = track.freq_hz
            err = frame_error_hz or 0.0
            top.fill_between(t, f - err, f + err, color=TRACE, alpha=0.18, lw=0, label="±1 sigma frame error")
            top.plot(t, f, color=TRACE, lw=1.3, label="ENF (fundamental)")
            top.axhline(track.nominal_hz, color=INK, lw=0.6, ls=":", alpha=0.6)
            top.set_title(f"Extracted ENF, nominal {track.nominal_hz} Hz")
            top.legend(loc="upper right", ncol=2)
            top.yaxis.set_major_formatter(mpl.ticker.FormatStrFormatter("%.3f"))
        else:
            reason = (no_enf_reason or "low_snr").replace("_", " ")
            top.text(
                0.5,
                0.5,
                f"No ENF detected ({reason})",
                transform=top.transAxes,
                ha="center",
                va="center",
                color=INK,
                fontsize=13,
            )
            top.set_title("Extracted ENF")
            top.set_yticks([])
        top.set_ylabel("Hz")
        top.grid(True)
        bottom.plot(t, track.snr_db, color=REF, lw=1.0)
        bottom.axhline(FRAME_SNR_DB, color=SPLICE, lw=0.8, ls="--", label=f"threshold {FRAME_SNR_DB:.0f} dB")
        bottom.set_ylabel("frame SNR (dB)")
        bottom.legend(loc="upper right")
        bottom.grid(True)
        _mark_events(top, edits)
        _mark_events(bottom, edits)
        bottom.set_xlabel("time from start of recording (s)")
        return _save(fig, path)


def _spectrum_png(path: Path, x: np.ndarray, rate: int, no_enf_reason: str | None) -> tuple[int, int]:
    """No frames were tracked: the long-window spectrum shows why (no peaks at mains harmonics)."""
    reason = (no_enf_reason or "no_hum").replace("_", " ")
    with mpl.rc_context(STYLE):
        fig, ax = plt.subplots(figsize=SIZE)
        fig.subplots_adjust(left=0.08, right=0.98, top=0.88, bottom=0.12)
        nper = min(len(x), 4 * rate)
        f, psd = signal.welch(x, fs=rate, window="hann", nperseg=nper, noverlap=nper // 2)
        sel = (f >= 40) & (f <= min(260, rate / 2))
        for g, style, color in ((50, "--", REF), (60, ":", TRACE)):
            for k in range(1, 5):
                if k * g <= f[sel][-1]:
                    ax.axvline(k * g, color=color, lw=1.0, ls=style, alpha=0.9)
        ax.plot(f[sel], 10.0 * np.log10(np.maximum(psd[sel], 1e-300)), color=INK, lw=0.8)
        ax.set_title(f"No ENF detected ({reason}): spectrum, dashed = 50 Hz family, dotted = 60 Hz family")
        ax.set_xlabel("frequency (Hz)")
        ax.set_ylabel("power (dB)")
        ax.grid(True)
        return _save(fig, path)


def _utc_ticks(start: datetime, span_sec: float) -> list[float]:
    """Offsets (s) of round wall-clock times inside the span, about six of them."""
    step = next((s for s in (5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600) if span_sec / s <= 7), 7200)
    first = step - (start.timestamp() % step)
    return [float(t) for t in np.arange(first % step, span_sec + 1e-9, step)]


def match_overlay_png(path: Path, match: Match) -> tuple[int, int] | None:
    if match.overlay is None or match.best_start is None:
        return None
    ov = match.overlay
    best = match.candidates[0]
    t = np.array(ov.offsets_sec)
    rel = t - t[0]
    enf = np.array([np.nan if v is None else v for v in ov.enf_hz])
    ref = np.array([np.nan if v is None else v for v in ov.ref_hz])
    with mpl.rc_context(STYLE):
        fig, ax = plt.subplots(figsize=SIZE)
        fig.subplots_adjust(left=0.08, right=0.98, top=0.88, bottom=0.14)
        ax.plot(rel, ref, color=REF, lw=1.2, label=f"reference: {best.source} ({best.area})")
        ax.plot(rel, enf, color=TRACE, lw=1.3, label="recording ENF")
        # Titles give the recording's start, the same instant the web report prints.
        start = best.start_utc - timedelta(seconds=best.align_sec)
        ax.set_title(
            f"Best whole-recording alignment #{best.rank}: recording starts {start:%Y-%m-%d %H:%M:%S} UTC  "
            f"r={best.correlation:.3f}  z={best.z:.1f}  ({match.status})"
        )
        ticks = _utc_ticks(best.start_utc, float(rel[-1]))
        ax.set_xticks(ticks)
        ax.set_xticklabels([f"{best.start_utc + timedelta(seconds=float(s)):%H:%M:%S}" for s in ticks])
        ax.set_xlim(0, float(rel[-1]))
        ax.set_xlabel("UTC time")
        ax.set_ylabel("Hz")
        ax.yaxis.set_major_formatter(mpl.ticker.FormatStrFormatter("%.3f"))
        ax.grid(True)
        ax.legend(loc="best")
        return _save(fig, path)
