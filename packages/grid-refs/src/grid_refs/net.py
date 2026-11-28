"""HTTP downloads with timeouts and size caps, plus a cache of upstream archives."""

from __future__ import annotations

import json
import logging
import os
import shutil
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from . import __version__
from .errors import GridRefsError

log = logging.getLogger("gridrefs")

USER_AGENT = f"ear-witness-gridrefs/{__version__}"
CHUNK = 1 << 20


@dataclass(frozen=True)
class HttpLimits:
    connect_timeout_sec: float = 30.0
    """Per-read socket timeout."""
    total_timeout_sec: float = 1800.0
    max_bytes: int = 2 * 1024**3


class Http:
    def __init__(self, limits: HttpLimits | None = None) -> None:
        self.limits = limits or HttpLimits()

    def _open(self, url: str):
        if not url.startswith("https://"):
            raise GridRefsError("internal", f"refusing non-HTTPS upstream URL: {url}")
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            return urllib.request.urlopen(req, timeout=self.limits.connect_timeout_sec)
        except urllib.error.HTTPError as exc:
            raise GridRefsError("internal", f"GET {url} failed: HTTP {exc.code}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise GridRefsError("internal", f"GET {url} failed: {exc}") from exc

    def _stream(self, url: str, sink) -> int:
        deadline = time.monotonic() + self.limits.total_timeout_sec
        total = 0
        with self._open(url) as resp:
            while True:
                try:
                    chunk = resp.read(CHUNK)
                except (TimeoutError, OSError) as exc:
                    raise GridRefsError("internal", f"GET {url} interrupted: {exc}") from exc
                if not chunk:
                    return total
                total += len(chunk)
                if total > self.limits.max_bytes:
                    raise GridRefsError("internal", f"GET {url} exceeded {self.limits.max_bytes} bytes")
                if time.monotonic() > deadline:
                    raise GridRefsError(
                        "internal", f"GET {url} exceeded {self.limits.total_timeout_sec:.0f} s"
                    )
                sink(chunk)

    def get_bytes(self, url: str) -> bytes:
        parts: list[bytes] = []
        self._stream(url, parts.append)
        return b"".join(parts)

    def download(self, url: str, dest: Path, tmp_dir: Path) -> int:
        """Streams to a temp file in tmp_dir, then moves it to dest."""
        tmp_dir.mkdir(parents=True, exist_ok=True)
        dest.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix="dl.", suffix=".part", dir=tmp_dir)
        try:
            with os.fdopen(fd, "wb") as fh:
                size = self._stream(url, fh.write)
            # shutil.move copies across filesystems; the final rename keeps dest atomic.
            staged = dest.with_name(f".{dest.name}.tmp")
            shutil.move(tmp, staged)
            os.replace(staged, dest)
            return size
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise


class ArchiveCache:
    """Keeps upstream monthly archives so later syncs reuse them instead of downloading again.

    A cached file is valid while its recorded `version` (an upstream modification marker)
    matches what the source publishes now.
    """

    def __init__(self, root: Path, http: Http, tmp_dir: Path) -> None:
        self.root = root
        self.http = http
        self.tmp_dir = tmp_dir

    def fetch(self, source_id: str, filename: str, url: str, version: str) -> Path:
        path = self.root / source_id / "archives" / filename
        meta_path = path.with_name(path.name + ".meta.json")
        if path.exists() and meta_path.exists():
            meta = json.loads(meta_path.read_text())
            if meta.get("version") == version and meta.get("size") == path.stat().st_size:
                log.info("cache hit %s/%s", source_id, filename)
                return path
        log.info("downloading %s", url)
        started = time.monotonic()
        size = self.http.download(url, path, self.tmp_dir)
        log.info("downloaded %s (%.1f MB in %.1f s)", filename, size / 1e6, time.monotonic() - started)
        meta_path.write_text(json.dumps({"url": url, "version": version, "size": size}))
        return path
