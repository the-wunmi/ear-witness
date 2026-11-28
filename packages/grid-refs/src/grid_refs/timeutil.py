from __future__ import annotations

import calendar
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta

SECONDS_PER_DAY = 86400


def utc_now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def day_start_iso(d: date) -> str:
    return f"{d.isoformat()}T00:00:00Z"


def epoch_day(d: date) -> int:
    """Days since 1970-01-01 for a UTC calendar day."""
    return (d - date(1970, 1, 1)).days


def from_epoch_day(n: int) -> date:
    return date(1970, 1, 1) + timedelta(days=int(n))


def days_between(start: date, end: date) -> Iterator[date]:
    """Inclusive range of calendar days."""
    d = start
    while d <= end:
        yield d
        d += timedelta(days=1)


def month_key(d: date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def month_bounds(key: str) -> tuple[date, date]:
    year, month = (int(p) for p in key.split("-"))
    return date(year, month, 1), date(year, month, calendar.monthrange(year, month)[1])


def parse_day(value: str) -> date:
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError(f"not a YYYY-MM-DD date: {value!r}") from exc
