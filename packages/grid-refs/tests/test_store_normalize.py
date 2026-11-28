from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import numpy as np
import pytest

from grid_refs.errors import GridRefsError
from grid_refs.normalize import SecondAccumulator
from grid_refs.sources import SOURCES
from grid_refs.store import SAMPLES_PER_DAY, SourceStore
from grid_refs.timeutil import epoch_day

META = SOURCES["gb_neso"].meta
DAY = date(2026, 10, 15)
T0 = epoch_day(DAY) * 86400


def test_accumulator_averages_samples_within_each_utc_second():
    acc = SecondAccumulator(50, {DAY})
    acc.add(np.array([T0 + 0.0, T0 + 0.5, T0 + 1.2, T0 + 1.9]), np.array([50.0, 50.2, 49.9, 49.8]))
    out = acc.pop(DAY)
    assert out is not None and out.dtype == np.float32 and out.shape == (SAMPLES_PER_DAY,)
    assert out[0] == pytest.approx(50.1, abs=1e-5)
    assert out[1] == pytest.approx(49.85, abs=1e-5)
    assert np.isnan(out[2:]).all()


def test_accumulator_drops_implausible_values_and_unwanted_days():
    acc = SecondAccumulator(50, {DAY})
    acc.add(np.array([T0, T0 + 1, T0 - 1, T0 + 2]), np.array([0.0, np.nan, 50.0, 50.01]))
    out = acc.pop(DAY)
    assert out is not None
    assert np.isnan(out[0]) and np.isnan(out[1])
    assert out[2] == pytest.approx(50.01, abs=1e-5)
    assert acc.days() == []


def test_accumulator_splits_across_midnight():
    nxt = date(2026, 10, 16)
    acc = SecondAccumulator(50, {DAY, nxt})
    acc.add(np.array([T0 + 86399.5, T0 + 86400.2]), np.array([50.1, 49.9]))
    assert acc.days() == [DAY, nxt]
    a, b = acc.pop(DAY), acc.pop(nxt)
    assert a is not None and b is not None
    assert a[-1] == pytest.approx(50.1, abs=1e-5) and b[0] == pytest.approx(49.9, abs=1e-5)


def test_put_day_is_idempotent_and_index_is_sorted(tmp_path: Path):
    store = SourceStore(tmp_path, META)
    values = np.full(SAMPLES_PER_DAY, 50.0, dtype=np.float32)
    values[:8640] = np.nan
    assert store.put_day(date(2026, 10, 2), values)
    assert store.put_day(DAY, values)
    store.save()
    again = SourceStore(tmp_path, META)
    assert not again.put_day(DAY, values)
    assert again.put_day(DAY, values, force=True)
    index = json.loads((tmp_path / "gb_neso" / "index.json").read_text())
    assert [d["date"] for d in index["days"]] == ["2026-10-02", "2026-10-15"]
    assert index["days"][0]["validRatio"] == 0.9
    raw = np.fromfile(tmp_path / "gb_neso" / index["days"][1]["file"], dtype="<f4")
    assert raw.size == SAMPLES_PER_DAY and np.isnan(raw[0]) and raw[-1] == 50.0
    summary = again.summary()
    assert summary["coverageStartUtc"] == "2026-10-02T00:00:00Z"
    assert summary["coverageEndUtc"] == "2026-10-16T00:00:00Z"
    assert summary["bytes"] == 2 * SAMPLES_PER_DAY * 4


def test_index_replacement_is_atomic(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    store = SourceStore(tmp_path, META)
    store.put_day(DAY, np.full(SAMPLES_PER_DAY, 50.0, dtype=np.float32))
    store.save()
    before = (tmp_path / "gb_neso" / "index.json").read_bytes()

    def failing_replace(src, dst):
        raise OSError("disk full")

    store.put_day(date(2026, 10, 16), np.full(SAMPLES_PER_DAY, 50.0, dtype=np.float32))
    monkeypatch.setattr("grid_refs.store.os.replace", failing_replace)
    with pytest.raises(OSError):
        store.save()
    assert (tmp_path / "gb_neso" / "index.json").read_bytes() == before
    leftovers = [p.name for p in (tmp_path / "gb_neso").iterdir() if p.name.endswith(".tmp")]
    assert leftovers == []


def test_foreign_index_is_rejected(tmp_path: Path):
    (tmp_path / "gb_neso").mkdir()
    (tmp_path / "gb_neso" / "index.json").write_text(json.dumps({"formatVersion": 99, "source": "gb_neso"}))
    with pytest.raises(GridRefsError) as err:
        SourceStore(tmp_path, META)
    assert err.value.code == "refs_invalid"
