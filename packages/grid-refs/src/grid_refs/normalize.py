"""Normalizes higher-rate frequency samples to one value per UTC second."""

from __future__ import annotations

from datetime import date

import numpy as np

from .store import SAMPLES_PER_DAY
from .timeutil import epoch_day, from_epoch_day

# Grid frequency outside nominal +-2.5 Hz means a meter fault or a blackout, not a usable reference.
PLAUSIBLE_DEVIATION_HZ = 2.5


class SecondAccumulator:
    """Accumulates (UTC epoch seconds, Hz) samples into per-second sums for selected UTC days."""

    def __init__(self, nominal_hz: int, wanted: set[date]) -> None:
        self.nominal_hz = nominal_hz
        self.wanted = {epoch_day(d) for d in wanted}
        self._sums: dict[int, np.ndarray] = {}
        self._counts: dict[int, np.ndarray] = {}

    def add(self, epoch_sec: np.ndarray, hz: np.ndarray) -> None:
        """`epoch_sec` holds float or int seconds since the Unix epoch, UTC."""
        t = np.floor(np.asarray(epoch_sec, dtype=np.float64)).astype(np.int64)
        f = np.asarray(hz, dtype=np.float64)
        ok = np.isfinite(f) & (np.abs(f - self.nominal_hz) <= PLAUSIBLE_DEVIATION_HZ)
        t, f = t[ok], f[ok]
        if t.size == 0:
            return
        day = t // SAMPLES_PER_DAY
        sec = t - day * SAMPLES_PER_DAY
        for d in np.unique(day):
            d = int(d)
            if d not in self.wanted:
                continue
            m = day == d
            sums = np.bincount(sec[m], weights=f[m], minlength=SAMPLES_PER_DAY)
            counts = np.bincount(sec[m], minlength=SAMPLES_PER_DAY)
            if d in self._sums:
                self._sums[d] += sums
                self._counts[d] += counts
            else:
                self._sums[d] = sums
                self._counts[d] = counts

    def pop(self, d: date) -> np.ndarray | None:
        """Per-second means for a day as float32 with NaN where no sample fell, or None if empty."""
        key = epoch_day(d)
        sums = self._sums.pop(key, None)
        counts = self._counts.pop(key, None)
        if sums is None or counts is None:
            return None
        out = np.full(SAMPLES_PER_DAY, np.nan, dtype=np.float32)
        have = counts > 0
        out[have] = (sums[have] / counts[have]).astype(np.float32)
        return out

    def days(self) -> list[date]:
        return sorted(from_epoch_day(k) for k in self._sums)
