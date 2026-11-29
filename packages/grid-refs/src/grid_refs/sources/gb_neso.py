"""GB system frequency from the NESO Data Portal (1 s, monthly CSVs, timestamps in GMT/UTC)."""

from __future__ import annotations

import io
import json
import re
import zipfile
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np
import pandas as pd

from ..errors import GridRefsError
from ..net import Http
from ..store import SourceMeta
from .base import Archive, Samples, Source

PACKAGE_API = "https://api.neso.energy/api/3/action/package_show?id=system-frequency-data"
_FILE_RE = re.compile(r"/f(?:new)?-(\d{4})-(\d{1,2})\.(csv|zip)$", re.IGNORECASE)
ARCHIVE_HOSTS = frozenset({"api.neso.energy"})
# A month of 1 s rows is about 75 MB of CSV; these leave room for growth and nothing more.
MAX_CSV_BYTES = 256 * 1024 * 1024
MAX_COMPRESSION_RATIO = 100
_CHUNK = 1024 * 1024


class GbNeso(Source):
    meta = SourceMeta(
        id="gb_neso",
        area="Great Britain",
        nominal_hz=50,
        title="NESO historic system frequency (GB, 1 s)",
        url="https://www.neso.energy/data-portal/system-frequency-data",
        license="NESO Open Data Licence (https://www.neso.energy/data-portal/ngeso-open-licence)",
    )
    # NESO states its timestamps are GMT from January 2020; older files have no stated time zone.
    earliest = date(2020, 1, 1)

    def list_archives(self, http: Http) -> list[Archive]:
        try:
            payload = json.loads(http.get_bytes(PACKAGE_API))
            resources = payload["result"]["resources"]
        except (ValueError, KeyError, TypeError) as exc:
            raise GridRefsError("internal", f"unexpected NESO catalogue response: {exc}") from exc
        return parse_catalogue(resources)

    def read_archive(self, path: Path, wanted: set[date], tmp_dir: Path) -> Iterator[Samples]:
        yield parse_csv(_open_csv(path))


def parse_catalogue(resources: list[dict]) -> list[Archive]:
    by_month: dict[str, Archive] = {}
    for res in resources:
        url = str(res.get("url") or "")
        m = _FILE_RE.search(url)
        if not m or not _trusted_url(url):
            continue
        month = f"{int(m.group(1)):04d}-{int(m.group(2)):02d}"
        version = f"{res.get('id')}@{res.get('last_modified') or res.get('metadata_modified') or ''}"
        filename = f"{month}.{m.group(3).lower()}"
        by_month[month] = Archive(month=month, url=url, filename=filename, version=version)
    return [by_month[k] for k in sorted(by_month)]


def _open_csv(path: Path) -> io.BufferedIOBase | Path:
    if path.suffix.lower() != ".zip":
        return path
    with zipfile.ZipFile(path) as zf:
        names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
        if len(names) != 1:
            raise GridRefsError("internal", f"{path.name}: expected one CSV inside, found {len(names)}")
        info = zf.getinfo(names[0])
        if info.file_size > MAX_CSV_BYTES:
            raise _too_big(path, f"declares {info.file_size} bytes")
        if info.compress_size > 0 and info.file_size / info.compress_size > MAX_COMPRESSION_RATIO:
            raise _too_big(path, f"compression ratio {info.file_size / info.compress_size:.0f}:1")
        out = io.BytesIO()
        with zf.open(info) as member:
            while chunk := member.read(_CHUNK):
                if out.tell() + len(chunk) > MAX_CSV_BYTES:
                    raise _too_big(path, "expands past its declared size")
                out.write(chunk)
        out.seek(0)
        return out


def _too_big(path: Path, why: str) -> GridRefsError:
    return GridRefsError(
        "internal",
        f"{path.name}: CSV inside {why}; refusing archives over {MAX_CSV_BYTES // 2**20} MiB "
        f"or {MAX_COMPRESSION_RATIO}:1 compression",
    )


def _trusted_url(url: str) -> bool:
    parts = urlsplit(url)
    return parts.scheme == "https" and (parts.hostname or "") in ARCHIVE_HOSTS


def parse_csv(src: io.BufferedIOBase | Path) -> Samples:
    """Parses a `dtm,f` file. Midnight rows may omit the time ("2026-10-01")."""
    df = pd.read_csv(src, usecols=[0, 1], header=0, names=["t", "f"], dtype={"t": str, "f": "float64"})
    ts = pd.to_datetime(df["t"].str.strip(), format="ISO8601", utc=True, errors="coerce")
    ok = ts.notna().to_numpy()
    sec = ts[ok].dt.as_unit("ms").astype("int64").to_numpy() / 1000.0
    return sec, df["f"].to_numpy(dtype=np.float64)[ok]
