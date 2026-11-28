from __future__ import annotations

import io
import json
import zipfile
from collections.abc import Callable
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from jsonschema import Draft202012Validator

from grid_refs.net import Http
from grid_refs.workspace import Workspace

FIXTURES = Path(__file__).parent / "fixtures"
SCHEMA_PATH = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "engine.schema.json"


def true_hz(epoch_sec: np.ndarray) -> np.ndarray:
    """The synthetic grid: slow wander around 50 Hz, distinct at every second."""
    t = np.asarray(epoch_sec, dtype=np.float64)
    return 50.0 + 0.04 * np.sin(t / 557.0) + 0.01 * np.sin(t / 31.0)


class FakeHttp(Http):
    """Serves registered URLs from memory and counts downloads."""

    def __init__(self) -> None:
        super().__init__()
        self.routes: dict[str, bytes | Callable[[], bytes]] = {}
        self.downloads: list[str] = []

    def _body(self, url: str) -> bytes:
        body = self.routes[url]
        return body() if callable(body) else body

    def get_bytes(self, url: str) -> bytes:
        return self._body(url)

    def download(self, url: str, dest: Path, tmp_dir: Path) -> int:
        self.downloads.append(url)
        data = self._body(url)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        return len(data)


@pytest.fixture
def http() -> FakeHttp:
    return FakeHttp()


@pytest.fixture
def ws(tmp_path: Path, http: FakeHttp) -> Workspace:
    return Workspace(
        refs_dir=tmp_path / "refs", cache_dir=tmp_path / "cache", tmp_dir=tmp_path / "tmp", http=http
    )


@pytest.fixture(scope="session")
def schema() -> dict:
    return json.loads(SCHEMA_PATH.read_text())


@pytest.fixture
def validate(schema: dict) -> Callable[[str, dict], None]:
    def _validate(name: str, doc: dict) -> None:
        sub = {"$schema": schema["$schema"], "$defs": schema["$defs"], "$ref": f"#/$defs/{name}"}
        Draft202012Validator(sub, format_checker=Draft202012Validator.FORMAT_CHECKER).validate(doc)

    return _validate


def neso_month_csv(days: list[date]) -> bytes:
    """A NESO-style `dtm,f` file at 1 s in UTC; midnight rows omit the time like the real files."""
    lines = ["dtm,f"]
    for d in days:
        start = pd.Timestamp(d, tz="UTC")
        stamps = pd.date_range(start, periods=86400, freq="s")
        hz = true_hz(stamps.as_unit("s").asi8.astype(np.float64))
        text = stamps.strftime("%Y-%m-%d %H:%M:%S")
        lines.append(f"{d.isoformat()},{hz[0]:.5f}")
        lines.extend(f"{t},{f:.5f}" for t, f in zip(text[1:], hz[1:], strict=True))
    return ("\n".join(lines) + "\n").encode()


def fingrid_day_csv(local_day: date) -> bytes:
    """A Fingrid-style daily file in Finnish local time, two samples per second averaging to true_hz."""
    naive = pd.date_range(
        pd.Timestamp(local_day), local_day + timedelta(days=1), freq="500ms", inclusive="left"
    )
    utc = naive.tz_localize("Europe/Helsinki").tz_convert("UTC")
    sec = np.floor(utc.as_unit("ms").asi8 / 1000.0)
    wobble = np.where(np.arange(len(naive)) % 2 == 0, 0.002, -0.002)
    hz = true_hz(sec) + wobble
    text = naive.strftime("%Y-%m-%d %H:%M:%S.%f").str.slice(0, 23)
    body = "Time,Value\n" + "\n".join(f"{t},{f:.6f}" for t, f in zip(text, hz, strict=True)) + "\n"
    return body.encode()


def fingrid_zip(local_days: list[date]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for d in local_days:
            zf.writestr(f"{d:%Y-%m}/Taajuusdata{d.isoformat()}.csv", fingrid_day_csv(d))
    return buf.getvalue()
