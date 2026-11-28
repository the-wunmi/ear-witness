"""Ingest, sync and sample installation. Results follow the RefsIngestResult contract."""

from __future__ import annotations

import json
import logging
import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np

from .errors import GridRefsError
from .normalize import SecondAccumulator
from .sources import SOURCES, Archive, Source
from .store import DTYPE, SAMPLES_PER_DAY, SourceStore
from .timeutil import month_bounds, month_key
from .workspace import Workspace

log = logging.getLogger("gridrefs")

SCHEMA_VERSION = 1
SAMPLE_DIR = Path(__file__).resolve().parents[2] / "fixtures" / "sample"
DEFAULT_LOOKBACK_DAYS = 90


def _result(source: Source, store: SourceStore, written: int, skipped: int, errors: list, started: float):
    return {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "refs_ingest",
        "source": source.meta.id,
        "daysWritten": written,
        "daysSkipped": skipped,
        "errors": errors,
        "summary": store.summary(),
        "timingMs": round((time.monotonic() - started) * 1000, 1),
    }


def _error(d: date | None, message: str) -> dict[str, Any]:
    return {"date": d.isoformat() if d else None, "message": message}


def get_source(source_id: str) -> Source:
    try:
        return SOURCES[source_id]
    except KeyError:
        known = ", ".join(sorted(SOURCES))
        raise GridRefsError(
            "bad_input", f"unknown source {source_id!r} (known: {known})", exit_code=2
        ) from None


def ingest_days(
    source: Source,
    ws: Workspace,
    days: list[date],
    force: bool = False,
    archives: list[Archive] | None = None,
) -> dict[str, Any]:
    """Normalizes the given UTC days from upstream archives into the store.

    Days already stored with identical bytes are skipped unless `force`. A day whose
    neighbouring archive month is not yet published is written with NaN where data is missing;
    a later sync rewrites it once that month appears.
    """
    started = time.monotonic()
    meta = source.meta
    errors: list[dict[str, Any]] = []
    with ws.lock(meta.id):
        store = SourceStore(ws.refs_dir, meta)
        too_early = [d for d in days if d < source.earliest]
        if too_early:
            errors.append(
                _error(too_early[0], f"{meta.id} is ingested from {source.earliest.isoformat()} onwards")
            )
        days = sorted(d for d in set(days) if d >= source.earliest)
        if not days:
            return _result(source, store, 0, 0, errors, started)

        published = {
            a.month: a for a in (archives if archives is not None else source.list_archives(ws.http))
        }
        latest = max(published) if published else "none"
        pending: dict[date, set[str]] = {}
        unpublished: dict[str, date] = {}
        for d in days:
            if month_key(d) not in published:
                unpublished.setdefault(month_key(d), d)
                continue
            pending[d] = source.months_for_day(d) & published.keys()
        for month, first in sorted(unpublished.items()):
            errors.append(_error(first, f"{meta.id} has not published {month} (latest: {latest})"))

        requested = set(pending)
        months = sorted(set().union(*pending.values())) if pending else []
        acc = SecondAccumulator(meta.nominal_hz, requested)
        written = skipped = 0
        for month in months:
            archive = published[month]
            wanted = {d for d, deps in pending.items() if month in deps}
            path = ws.cache.fetch(meta.id, archive.filename, archive.url, archive.version)
            try:
                for t, hz in source.read_archive(path, wanted, ws.tmp_dir):
                    acc.add(t, hz)
            except GridRefsError:
                raise
            except Exception as exc:
                path.unlink(missing_ok=True)
                raise GridRefsError("internal", f"{meta.id} {archive.filename} is unreadable: {exc}") from exc
            done = sorted(d for d, deps in pending.items() if max(deps) <= month)
            for d in done:
                del pending[d]
                values = acc.pop(d)
                if values is None:
                    errors.append(_error(d, "the published archive has no samples for this day"))
                elif store.put_day(d, values, force=force):
                    written += 1
                else:
                    skipped += 1
            if written or not store.index_path.exists():
                store.save()
            log.info("%s %s: %d written, %d unchanged so far", meta.id, month, written, skipped)

        state = ws.processed_months(meta.id)
        for month in months:
            if set(source.affected_days(month)) <= requested:
                state[month] = published[month].version
        ws.save_processed_months(meta.id, state)
        return _result(source, store, written, skipped, errors, started)


def ingest_range(source_id: str, ws: Workspace, start: date, end: date, force: bool) -> dict[str, Any]:
    if end < start:
        raise GridRefsError("bad_input", "--to is earlier than --from", exit_code=2)
    if (end - start).days > 3660:
        raise GridRefsError("bad_input", "ingest at most ten years per call", exit_code=2)
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    return ingest_days(get_source(source_id), ws, days, force=force)


def sync(
    ws: Workspace,
    source_ids: list[str] | None = None,
    lookback_days: int = DEFAULT_LOOKBACK_DAYS,
    today: date | None = None,
) -> dict[str, Any]:
    """Fetches recently published archive months that are new or changed since the last sync.

    Each source fails independently: its error is reported in its result and the others run.
    """
    started = time.monotonic()
    today = today or datetime.now(UTC).date()
    cutoff = today - timedelta(days=lookback_days)
    results = []
    for source_id in source_ids or sorted(SOURCES):
        source = get_source(source_id)
        source_started = time.monotonic()
        try:
            archives = source.list_archives(ws.http)
            done = ws.processed_months(source_id)
            fresh = [
                a for a in archives if month_bounds(a.month)[1] >= cutoff and done.get(a.month) != a.version
            ]
            published = {a.month for a in archives}
            # A neighbour day whose own month is unpublished waits for that month's archive.
            days = sorted(
                {d for a in fresh for d in source.affected_days(a.month) if month_key(d) in published}
            )
            log.info("%s: %d archive month(s) to process (%d days)", source_id, len(fresh), len(days))
            results.append(ingest_days(source, ws, days, archives=archives))
        except GridRefsError as exc:
            log.error("%s: %s", source_id, exc.message)
            store = SourceStore(ws.refs_dir, source.meta)
            results.append(_result(source, store, 0, 0, [_error(None, exc.message)], source_started))
    return {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "refs_sync",
        "results": results,
        "timingMs": round((time.monotonic() - started) * 1000, 1),
    }


def install_sample(ws: Workspace, sample_dir: Path = SAMPLE_DIR) -> dict[str, Any]:
    """Merges the committed sample excerpt into the refs dir. Existing days are never replaced."""
    started = time.monotonic()
    source_dirs = sorted(p.parent for p in sample_dir.glob("*/index.json"))
    if len(source_dirs) != 1:
        raise GridRefsError("internal", f"{sample_dir} must hold exactly one source directory")
    sample = json.loads((source_dirs[0] / "index.json").read_text())
    source = get_source(sample["source"])
    errors: list[dict[str, Any]] = []
    written = skipped = 0
    with ws.lock(source.meta.id):
        store = SourceStore(ws.refs_dir, source.meta)
        existing = store.days
        for entry in sample["days"]:
            d = date.fromisoformat(entry["date"])
            if entry["date"] in existing:
                skipped += 1
                continue
            values = np.fromfile(source_dirs[0] / entry["file"], dtype=DTYPE)
            if values.size != SAMPLES_PER_DAY:
                errors.append(_error(d, "sample day file has the wrong length"))
                continue
            store.put_day(d, values)
            if store.day_sha(d) != entry["sha256"]:
                raise GridRefsError("internal", f"sample day {entry['date']} does not match its sha256")
            written += 1
        if written or not store.index_path.exists():
            store.save()
    return _result(source, store, written, skipped, errors, started)


def list_sources(ws: Workspace) -> dict[str, Any]:
    return {
        "schemaVersion": SCHEMA_VERSION,
        "kind": "refs_list",
        "sources": [SourceStore(ws.refs_dir, s.meta).summary() for s in SOURCES.values()],
    }
