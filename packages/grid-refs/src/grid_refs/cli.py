"""`gridrefs` CLI: one JSON document on stdout, logs on stderr, EngineError on failure."""

from __future__ import annotations

import argparse
import json
import logging
import sys
from typing import Any

from . import __version__
from .errors import GridRefsError
from .ingest import DEFAULT_LOOKBACK_DAYS, SCHEMA_VERSION, ingest_range, install_sample, list_sources, sync
from .timeutil import parse_day
from .workspace import Workspace


class _Parser(argparse.ArgumentParser):
    def error(self, message: str) -> None:  # type: ignore[override]
        raise GridRefsError("bad_input", message, exit_code=2)


def build_parser() -> argparse.ArgumentParser:
    p = _Parser(prog="gridrefs", description="Public grid-frequency reference ingesters")
    p.add_argument("--refs-dir", help="reference store (default $REFS_DIR or $DATA_DIR/refs)")
    p.add_argument("-v", "--verbose", action="store_true")
    sub = p.add_subparsers(dest="command", required=True, parser_class=_Parser)
    sub.add_parser("list", help="list known sources and local coverage")
    ing = sub.add_parser("ingest", help="ingest a UTC date range from one source")
    ing.add_argument("source")
    ing.add_argument("--from", dest="start", required=True, type=parse_day)
    ing.add_argument("--to", dest="end", required=True, type=parse_day)
    ing.add_argument("--force", action="store_true", help="rewrite days even if unchanged")
    sy = sub.add_parser("sync", help="fetch recently published data that is not stored yet")
    sy.add_argument("--sources", help="comma-separated source ids (default: all)")
    sy.add_argument("--lookback-days", type=int, default=DEFAULT_LOOKBACK_DAYS)
    sub.add_parser("install-sample", help="copy the committed sample excerpt into the refs dir")
    sub.add_parser("version")
    return p


def run(argv: list[str]) -> dict[str, Any]:
    args = build_parser().parse_args(argv)
    logging.basicConfig(
        stream=sys.stderr,
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    if args.command == "version":
        return {"version": __version__}
    ws = Workspace.resolve(args.refs_dir)
    if args.command == "list":
        return list_sources(ws)
    if args.command == "ingest":
        return ingest_range(args.source, ws, args.start, args.end, args.force)
    if args.command == "sync":
        if args.lookback_days < 1:
            raise GridRefsError("bad_input", "--lookback-days must be at least 1", exit_code=2)
        ids = [s.strip() for s in args.sources.split(",") if s.strip()] if args.sources else None
        return sync(ws, ids, args.lookback_days)
    return install_sample(ws)


def main(argv: list[str] | None = None) -> int:
    try:
        out = run(sys.argv[1:] if argv is None else argv)
        code = 0
    except GridRefsError as exc:
        out = {
            "schemaVersion": SCHEMA_VERSION,
            "kind": "error",
            "error": {"code": exc.code, "message": exc.message},
        }
        code = exc.exit_code
    except Exception as exc:
        logging.getLogger("gridrefs").exception("internal error")
        out = {
            "schemaVersion": SCHEMA_VERSION,
            "kind": "error",
            "error": {"code": "internal", "message": str(exc)},
        }
        code = 1
    sys.stdout.write(json.dumps(out) + "\n")
    sys.stdout.flush()
    return code


if __name__ == "__main__":
    raise SystemExit(main())
