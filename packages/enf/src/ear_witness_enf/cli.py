"""`enf` command line. stdout: exactly one JSON document. stderr: logs. Exit 0 / 2 bad input / 1 internal."""

import argparse
import json
import logging
import sys
import traceback
from datetime import UTC, datetime
from pathlib import Path

from . import SCHEMA_VERSION, __version__
from .errors import BadInputError, EngineError

log = logging.getLogger("enf")


class _Parser(argparse.ArgumentParser):
    def error(self, message: str):  # type: ignore[override]
        raise BadInputError("bad_input", message)


def _iso(value: str) -> datetime:
    try:
        t = datetime.fromisoformat(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"not an ISO-8601 time: {value!r}") from exc
    return t.replace(tzinfo=UTC) if t.tzinfo is None else t.astimezone(UTC)


def _positive(value: str) -> float:
    try:
        v = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"not a number: {value!r}") from exc
    if not 0 < v <= 120:
        raise argparse.ArgumentTypeError(f"must be in (0, 120]: {value}")
    return v


def _parser() -> argparse.ArgumentParser:
    p = _Parser(prog="enf", description="Electrical Network Frequency forensic engine")
    sub = p.add_subparsers(dest="command", required=True, parser_class=_Parser)

    a = sub.add_parser("analyze", help="analyse a mono WAV file")
    a.add_argument("wav", type=Path)
    a.add_argument("--out", type=Path, required=True)
    a.add_argument("--grid", choices=["auto", "50", "60"], default="auto")
    a.add_argument("--frame-sec", type=_positive, default=8.0)
    a.add_argument("--hop-sec", type=_positive, default=1.0)
    a.add_argument("--refs", type=Path)
    a.add_argument("--from", dest="time_from", type=_iso)
    a.add_argument("--to", dest="time_to", type=_iso)

    m = sub.add_parser("match", help="match an analysis against grid references")
    m.add_argument("analysis", type=Path)
    m.add_argument("--refs", type=Path, required=True)
    m.add_argument("--out", type=Path, required=True)
    m.add_argument("--from", dest="time_from", type=_iso)
    m.add_argument("--to", dest="time_to", type=_iso)

    sub.add_parser("selftest", help="run built-in checks on synthetic recordings")
    sub.add_parser("version", help="print the engine version")
    return p


def _dispatch(args: argparse.Namespace) -> tuple[dict, int]:
    if getattr(args, "time_from", None) and getattr(args, "time_to", None) and args.time_from >= args.time_to:
        raise BadInputError("bad_input", "--from must be earlier than --to")
    if args.command == "analyze":
        if args.hop_sec > args.frame_sec:
            raise BadInputError("bad_input", "--hop-sec must not exceed --frame-sec")
        if (args.time_from or args.time_to) and args.refs is None:
            raise BadInputError("bad_input", "--from/--to require --refs")
        from .analyze import run_analyze

        return run_analyze(
            args.wav,
            args.out,
            args.grid,
            args.frame_sec,
            args.hop_sec,
            args.refs,
            args.time_from,
            args.time_to,
        ), 0
    if args.command == "match":
        from .analyze import run_match_command

        return run_match_command(args.analysis, args.refs, args.out, args.time_from, args.time_to), 0
    if args.command == "selftest":
        from .selftest import run_selftest

        result = run_selftest()
        return result, 0 if result["ok"] else 1
    return {"version": __version__}, 0


def _error(code: str, message: str) -> dict:
    return {"schemaVersion": SCHEMA_VERSION, "kind": "error", "error": {"code": code, "message": message}}


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    try:
        doc, code = _dispatch(_parser().parse_args(argv))
    except EngineError as exc:
        doc, code = _error(exc.code, exc.message), exc.exit_code
        log.error("%s: %s", exc.code, exc.message)
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        doc, code = _error("internal", f"{type(exc).__name__}: {exc}"), 1
    sys.stdout.write(json.dumps(doc, allow_nan=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()
    return code


if __name__ == "__main__":
    sys.exit(main())
