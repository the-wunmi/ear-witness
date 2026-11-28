"""The on-disk reference format shared with the ENF engine (contracts/src/refs.ts).

<refs_dir>/<source>/index.json              RefSourceIndex, replaced atomically
<refs_dir>/<source>/<YYYY>/<YYYY-MM-DD>.f32 86400 float32 LE Hz, NaN = missing, t0 = 00:00:00Z
"""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import numpy as np

from .errors import GridRefsError
from .timeutil import SECONDS_PER_DAY, day_start_iso, utc_now_iso

FORMAT_VERSION = 1
PERIOD_SEC = 1
SAMPLES_PER_DAY = SECONDS_PER_DAY // PERIOD_SEC
DTYPE = np.dtype("<f4")


@dataclass(frozen=True)
class SourceMeta:
    id: str
    area: str
    nominal_hz: int
    title: str
    url: str
    license: str


def atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        os.fchmod(fd, 0o644)
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def day_relpath(d: date) -> str:
    return f"{d.year:04d}/{d.isoformat()}.f32"


def encode_day(values: np.ndarray) -> bytes:
    if values.shape != (SAMPLES_PER_DAY,):
        raise ValueError(f"a day holds {SAMPLES_PER_DAY} samples, got {values.shape}")
    return np.ascontiguousarray(values, dtype=DTYPE).tobytes()


class SourceStore:
    """Reads and writes one source directory. Not safe for concurrent writers: hold the lock."""

    def __init__(self, refs_dir: Path, meta: SourceMeta) -> None:
        self.meta = meta
        self.dir = refs_dir / meta.id
        self.index_path = self.dir / "index.json"
        self._index = self._load()

    def _load(self) -> dict[str, Any]:
        if self.index_path.exists():
            index = json.loads(self.index_path.read_text())
            if index.get("formatVersion") != FORMAT_VERSION or index.get("source") != self.meta.id:
                raise GridRefsError(
                    "refs_invalid",
                    f"{self.index_path} is not a format-{FORMAT_VERSION} index for {self.meta.id}",
                )
            return index
        return {"days": []}

    @property
    def days(self) -> dict[str, dict[str, Any]]:
        return {d["date"]: d for d in self._index["days"]}

    def day_sha(self, d: date) -> str | None:
        entry = self.days.get(d.isoformat())
        return entry["sha256"] if entry else None

    def put_day(self, d: date, values: np.ndarray, force: bool = False) -> bool:
        """Writes a day file and records it in the in-memory index; call save() to publish.

        Returns False without writing when the day is already stored with identical bytes.
        """
        data = encode_day(values)
        sha = hashlib.sha256(data).hexdigest()
        if not force and self.day_sha(d) == sha and (self.dir / day_relpath(d)).exists():
            return False
        rel = day_relpath(d)
        atomic_write_bytes(self.dir / rel, data)
        entry = {
            "date": d.isoformat(),
            "file": rel,
            "samples": SAMPLES_PER_DAY,
            "validRatio": round(float(np.isfinite(values).mean()), 6),
            "sha256": sha,
        }
        days = self.days
        days[entry["date"]] = entry
        self._index["days"] = [days[k] for k in sorted(days)]
        return True

    def save(self) -> None:
        index = {
            "formatVersion": FORMAT_VERSION,
            "source": self.meta.id,
            "area": self.meta.area,
            "nominalHz": self.meta.nominal_hz,
            "periodSec": PERIOD_SEC,
            "dtype": "float32le",
            "title": self.meta.title,
            "url": self.meta.url,
            "license": self.meta.license,
            "updatedUtc": utc_now_iso(),
            "days": self._index["days"],
        }
        atomic_write_bytes(self.index_path, (json.dumps(index, indent=1) + "\n").encode())
        self._index = index

    def summary(self) -> dict[str, Any]:
        days = self._index["days"]
        first = date.fromisoformat(days[0]["date"]) if days else None
        last = date.fromisoformat(days[-1]["date"]) if days else None
        return {
            "source": self.meta.id,
            "area": self.meta.area,
            "nominalHz": self.meta.nominal_hz,
            "periodSec": PERIOD_SEC,
            "title": self.meta.title,
            "days": len(days),
            "coverageStartUtc": day_start_iso(first) if first else None,
            "coverageEndUtc": day_start_iso(last + timedelta(days=1)) if last else None,
            "updatedUtc": self._index.get("updatedUtc"),
            "bytes": sum(d["samples"] * DTYPE.itemsize for d in days),
        }
