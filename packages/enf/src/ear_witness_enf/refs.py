"""Reader for the on-disk grid frequency reference format written by grid-refs.

<refs>/<source>/index.json and <refs>/<source>/<YYYY>/<YYYY-MM-DD>.f32 (float32 LE, NaN = missing,
first sample at 00:00:00 UTC, periodSec seconds per sample).
"""

import json
import logging
import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import numpy as np

from .errors import BadInputError

log = logging.getLogger(__name__)
SOURCE_RE = re.compile(r"^[a-z][a-z0-9_]{1,31}$")
DAY_FILE_RE = re.compile(r"^\d{4}/\d{4}-\d{2}-\d{2}\.f32$")


@dataclass(frozen=True)
class RefSource:
    source: str
    area: str
    nominal_hz: int
    period_sec: float
    root: Path
    days: dict[date, str]

    @property
    def samples_per_day(self) -> int:
        return round(86400 / self.period_sec)

    @property
    def first_day(self) -> date:
        return min(self.days)

    @property
    def last_day(self) -> date:
        return max(self.days)

    def load(self, start: datetime, end: datetime) -> tuple[datetime, np.ndarray]:
        """Samples covering [start, end), NaN where a day is missing. Returns the first sample time."""
        day0 = start.date()
        t0 = datetime(day0.year, day0.month, day0.day, tzinfo=UTC)
        first = int((start - t0).total_seconds() // self.period_sec)
        last = int(np.ceil((end - t0).total_seconds() / self.period_sec))
        out = np.full(last - first, np.nan, dtype=np.float64)
        spd = self.samples_per_day
        d = day0
        while True:
            d_start = (d - day0).days * spd
            if d_start >= last:
                break
            rel = self.days.get(d)
            if rel is not None:
                arr = _read_day(self.root / rel, spd)
                if arr is not None:
                    lo, hi = max(first, d_start), min(last, d_start + spd)
                    out[lo - first : hi - first] = arr[lo - d_start : hi - d_start]
            d += timedelta(days=1)
        return t0 + timedelta(seconds=first * self.period_sec), out


def _read_day(path: Path, expected: int) -> np.ndarray | None:
    try:
        arr = np.fromfile(path, dtype="<f4")
    except OSError as exc:
        log.warning("cannot read reference day %s: %s", path, exc)
        return None
    if arr.size != expected:
        log.warning("reference day %s has %d samples, expected %d", path, arr.size, expected)
        return None
    return arr.astype(np.float64)


def _parse_index(root: Path) -> RefSource | None:
    try:
        idx = json.loads((root / "index.json").read_text())
        source = str(idx["source"])
        nominal = int(idx["nominalHz"])
        period = float(idx["periodSec"])
        if (
            idx.get("formatVersion") != 1
            or idx.get("dtype") != "float32le"
            or not SOURCE_RE.match(source)
            or nominal not in (50, 60)
            or period <= 0
            or (86400 / period) % 1
        ):
            raise ValueError("unsupported index header")
        days = {}
        for day in idx["days"]:
            rel = str(day["file"])
            if not DAY_FILE_RE.match(rel):
                raise ValueError(f"bad day file path {rel!r}")
            days[date.fromisoformat(day["date"])] = rel
    except (OSError, ValueError, KeyError, TypeError) as exc:
        log.warning("skipping reference source %s: %s", root.name, exc)
        return None
    if not days:
        return None
    return RefSource(source, str(idx.get("area", source)), nominal, period, root, days)


def discover(refs_dir: Path) -> list[RefSource]:
    if not refs_dir.exists():
        return []
    if not refs_dir.is_dir():
        raise BadInputError("refs_invalid", f"reference path is not a directory: {refs_dir}")
    sources = []
    for child in sorted(refs_dir.iterdir()):
        if child.is_dir() and (child / "index.json").is_file():
            src = _parse_index(child)
            if src is not None:
                sources.append(src)
    return sources
