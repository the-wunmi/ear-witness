from __future__ import annotations

import fcntl
import json
import os
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from .errors import GridRefsError
from .net import ArchiveCache, Http
from .store import atomic_write_bytes


@dataclass
class Workspace:
    """Filesystem locations: references (read by the engine), archive cache, scratch space."""

    refs_dir: Path
    cache_dir: Path
    tmp_dir: Path
    http: Http

    @classmethod
    def resolve(cls, refs_dir: str | None, http: Http | None = None) -> Workspace:
        data_dir = os.environ.get("DATA_DIR")
        if refs_dir is None:
            refs_dir = os.environ.get("REFS_DIR") or (str(Path(data_dir) / "refs") if data_dir else None)
        if refs_dir is None:
            raise GridRefsError("bad_input", "set --refs-dir, REFS_DIR or DATA_DIR", exit_code=2)
        refs = Path(refs_dir).expanduser().resolve()
        base = Path(data_dir).expanduser().resolve() if data_dir else refs.parent
        return cls(
            refs_dir=refs, cache_dir=base / "cache" / "gridrefs", tmp_dir=base / "tmp", http=http or Http()
        )

    @property
    def cache(self) -> ArchiveCache:
        return ArchiveCache(self.cache_dir, self.http, self.tmp_dir)

    @contextmanager
    def lock(self, source_id: str) -> Iterator[None]:
        """Exclusive per-source writer lock, so a scheduled sync and a manual run cannot interleave."""
        path = self.cache_dir / source_id / "ingest.lock"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a") as fh:
            try:
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise GridRefsError("internal", f"another gridrefs process is writing {source_id}") from exc
            try:
                yield
            finally:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)

    def _state_path(self, source_id: str) -> Path:
        return self.cache_dir / source_id / "state.json"

    def processed_months(self, source_id: str) -> dict[str, str]:
        """Archive month -> upstream version already fully normalized into the store."""
        path = self._state_path(source_id)
        return json.loads(path.read_text()).get("months", {}) if path.exists() else {}

    def save_processed_months(self, source_id: str, months: dict[str, str]) -> None:
        data = json.dumps({"months": dict(sorted(months.items()))}, indent=1).encode()
        atomic_write_bytes(self._state_path(source_id), data)
