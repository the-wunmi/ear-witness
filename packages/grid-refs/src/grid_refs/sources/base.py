from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import numpy as np

from ..net import Http
from ..store import SourceMeta
from ..timeutil import month_bounds, month_key


@dataclass(frozen=True)
class Archive:
    """One published upstream file covering a calendar month."""

    month: str
    url: str
    filename: str
    version: str


Samples = tuple[np.ndarray, np.ndarray]
"""(UTC epoch seconds as float64, frequency in Hz as float64)."""


class Source(ABC):
    meta: SourceMeta
    earliest: date
    """First UTC day this ingester can normalize correctly."""

    @abstractmethod
    def list_archives(self, http: Http) -> list[Archive]:
        """Every monthly archive the source currently publishes, ascending by month."""

    @abstractmethod
    def read_archive(self, path: Path, wanted: set[date], tmp_dir: Path) -> Iterator[Samples]:
        """Yields samples from an archive, covering at least the wanted UTC days it holds."""

    def months_for_day(self, d: date) -> set[str]:
        """Archive months whose data falls inside UTC day `d`."""
        return {month_key(d)}

    def affected_days(self, month: str) -> list[date]:
        """UTC days that draw on the given archive month."""
        first, last = month_bounds(month)
        candidates = [first - timedelta(days=1), *_range(first, last), last + timedelta(days=1)]
        return [d for d in candidates if d >= self.earliest and month in self.months_for_day(d)]


def _range(a: date, b: date) -> Iterator[date]:
    while a <= b:
        yield a
        a += timedelta(days=1)
