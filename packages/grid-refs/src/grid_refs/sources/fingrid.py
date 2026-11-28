"""Nordic system frequency from Fingrid dataset 339 (10 Hz, monthly archives of daily CSVs).

Timestamps are Finnish local time (UTC+2, UTC+3 in summer), so each UTC day draws on two
local-day files and, at a month's end, on two monthly archives.
"""

from __future__ import annotations

import io
import json
import re
import shutil
import tempfile
import zipfile
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import py7zr

from ..errors import GridRefsError
from ..net import Http
from ..store import SourceMeta
from ..timeutil import month_key
from .base import Archive, Samples, Source

DATASET_PAGE = "https://data.fingrid.fi/en/datasets/339"
FILES_BASE = "https://data.fingrid.fi"
LOCAL_TZ = "Europe/Helsinki"
_NEXT_DATA_RE = re.compile(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', re.S)
_LINK_RE = re.compile(r"^/files/339/[\w./-]*?(\d{4})-(\d{2})\.(zip|7z)$")
_DAY_RE = re.compile(r"(\d{4}-\d{2}-\d{2})\.csv$", re.IGNORECASE)


class Fingrid(Source):
    meta = SourceMeta(
        id="fingrid",
        area="Nordic",
        nominal_hz=50,
        title="Fingrid frequency, historical data (Nordic, 10 Hz averaged to 1 s)",
        url=DATASET_PAGE,
        license="CC BY 4.0, Fingrid Oyj (https://creativecommons.org/licenses/by/4.0/)",
    )
    earliest = date(2015, 1, 1)

    def list_archives(self, http: Http) -> list[Archive]:
        return parse_dataset_page(http.get_bytes(DATASET_PAGE).decode("utf-8", "replace"))

    def months_for_day(self, d: date) -> set[str]:
        return {month_key(d), month_key(d + timedelta(days=1))}

    def read_archive(self, path: Path, wanted: set[date], tmp_dir: Path) -> Iterator[Samples]:
        # Local day L spans the end of UTC day L-1 and most of UTC day L.
        local_days = wanted | {d + timedelta(days=1) for d in wanted}
        if path.suffix.lower() == ".zip":
            with zipfile.ZipFile(path) as zf:
                for name in _select(zf.namelist(), local_days):
                    yield parse_csv(io.BytesIO(zf.read(name)))
            return
        tmp_dir.mkdir(parents=True, exist_ok=True)
        work = Path(tempfile.mkdtemp(prefix="fingrid.", dir=tmp_dir))
        try:
            with py7zr.SevenZipFile(path) as archive:
                targets = _select(archive.getnames(), local_days)
                if not targets:
                    return
                # One extract call: archives are solid, so per-file calls would decompress repeatedly.
                archive.extract(path=work, targets=targets)
            for name in targets:
                yield parse_csv(work / name)
        finally:
            shutil.rmtree(work, ignore_errors=True)


def parse_dataset_page(html: str) -> list[Archive]:
    m = _NEXT_DATA_RE.search(html)
    if not m:
        raise GridRefsError("internal", "Fingrid dataset page has no embedded file list")
    try:
        files = json.loads(m.group(1))["props"]["pageProps"]["datasetFile"]["data"]
    except (ValueError, KeyError, TypeError) as exc:
        raise GridRefsError("internal", f"unexpected Fingrid file list: {exc}") from exc
    by_month: dict[str, Archive] = {}
    for f in sorted(files, key=lambda f: int(f.get("id") or 0)):
        link = str(f.get("link") or "")
        lm = _LINK_RE.match(link)
        if not lm:
            continue
        month = f"{lm.group(1)}-{lm.group(2)}"
        archive = Archive(
            month=month,
            url=FILES_BASE + link,
            filename=f"{month}.{lm.group(3)}",
            version=f"{f.get('id')}@{f.get('modifiedAtUtc')}:{f.get('size')}",
        )
        by_month[month] = archive
    return [by_month[k] for k in sorted(by_month)]


def _select(names: list[str], local_days: set[date]) -> list[str]:
    out = []
    for name in names:
        m = _DAY_RE.search(name)
        if m and date.fromisoformat(m.group(1)) in local_days:
            out.append(name)
    return sorted(out)


def parse_csv(src: io.BufferedIOBase | Path) -> Samples:
    """Parses a `Time,Value` daily file in Finnish local time into UTC seconds.

    The repeated hour when summer time ends is resolved from row order; if a gap makes that
    impossible, the ambiguous hour is dropped rather than guessed.
    """
    df = pd.read_csv(src, usecols=[0, 1], header=0, names=["t", "f"], dtype={"t": str, "f": "float64"})
    naive = pd.DatetimeIndex(pd.to_datetime(df["t"].str.strip(), format="ISO8601", errors="coerce"))
    try:
        local = naive.tz_localize(LOCAL_TZ, ambiguous="infer", nonexistent="NaT")
    except ValueError:
        local = naive.tz_localize(LOCAL_TZ, ambiguous="NaT", nonexistent="NaT")
    ok = ~local.isna()
    sec = local[ok].as_unit("ms").asi8 / 1000.0
    return sec, df["f"].to_numpy(dtype=np.float64)[ok]
