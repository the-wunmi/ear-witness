from __future__ import annotations

import json
from datetime import date, timedelta

import numpy as np
import pytest

from grid_refs.errors import GridRefsError
from grid_refs.ingest import ingest_range, install_sample, list_sources, sync
from grid_refs.sources.fingrid import DATASET_PAGE
from grid_refs.sources.gb_neso import PACKAGE_API
from grid_refs.store import SAMPLES_PER_DAY
from grid_refs.timeutil import epoch_day

from .conftest import FIXTURES, fingrid_zip, neso_month_csv, true_hz

NESO_URL = "https://api.neso.energy/dataset/x/resource/{rid}/download/fnew-{y}-{m}.csv"


def day_values(ws, source: str, d: date) -> np.ndarray:
    return np.fromfile(ws.refs_dir / source / f"{d.year}" / f"{d.isoformat()}.f32", dtype="<f4")


def expected(d: date) -> np.ndarray:
    return true_hz(epoch_day(d) * 86400 + np.arange(SAMPLES_PER_DAY, dtype=np.float64))


def serve_neso(http, months: dict[str, list[date]], modified: str = "2026-11-10T16:14:01") -> None:
    resources = []
    for i, (month, days) in enumerate(sorted(months.items())):
        y, m = month.split("-")
        url = NESO_URL.format(rid=f"r{i}", y=y, m=int(m))
        resources.append({"id": f"r{i}", "url": url, "last_modified": modified, "name": month})
        http.routes[url] = lambda days=days: neso_month_csv(days)
    http.routes[PACKAGE_API] = json.dumps({"result": {"resources": resources}}).encode()


def serve_fingrid(http, months: dict[str, list[date]]) -> None:
    files = []
    for i, (month, local_days) in enumerate(sorted(months.items())):
        link = f"/files/339/{month[:4]}/{month}.zip"
        files.append({"id": i + 1, "link": link, "modifiedAtUtc": "2026-10-15T06:51:54.000Z", "size": i})
        http.routes["https://data.fingrid.fi" + link] = lambda d=local_days: fingrid_zip(d)
    payload = json.dumps({"props": {"pageProps": {"datasetFile": {"data": files}}}})
    page = f'<html><script id="__NEXT_DATA__" type="application/json">{payload}</script></html>'
    http.routes[DATASET_PAGE] = page.encode()


def test_neso_ingest_normalizes_and_is_idempotent(ws, http, validate):
    days = [date(2026, 10, 14), date(2026, 10, 15)]
    serve_neso(http, {"2026-10": days})
    first = ingest_range("gb_neso", ws, days[0], days[1], force=False)
    validate("RefsIngestResult", first)
    assert (first["daysWritten"], first["daysSkipped"], first["errors"]) == (2, 0, [])
    for d in days:
        np.testing.assert_allclose(day_values(ws, "gb_neso", d), expected(d), atol=1e-4)
    index = json.loads((ws.refs_dir / "gb_neso" / "index.json").read_text())
    validate("RefSourceIndex", index)

    again = ingest_range("gb_neso", ws, days[0], days[1], force=False)
    assert (again["daysWritten"], again["daysSkipped"]) == (0, 2)
    assert len(http.downloads) == 1, "the cached monthly archive is reused"
    forced = ingest_range("gb_neso", ws, days[0], days[1], force=True)
    assert forced["daysWritten"] == 2


def test_ingest_reports_unpublished_months_and_unsupported_history(ws, http, validate):
    serve_neso(http, {"2026-10": [date(2026, 10, 31)]})
    result = ingest_range("gb_neso", ws, date(2019, 12, 31), date(2019, 12, 31), force=False)
    assert result["errors"][0]["message"].startswith("gb_neso is ingested from 2020-01-01")
    result = ingest_range("gb_neso", ws, date(2026, 10, 31), date(2026, 11, 1), force=False)
    validate("RefsIngestResult", result)
    assert result["daysWritten"] == 1
    assert result["errors"] == [
        {"date": "2026-11-01", "message": "gb_neso has not published 2026-11 (latest: 2026-10)"}
    ]


def test_fingrid_local_time_days_complete_when_the_next_month_is_published(ws, http, validate):
    sep = [date(2026, 9, 29), date(2026, 9, 30)]
    serve_fingrid(http, {"2026-09": sep})
    result = ingest_range("fingrid", ws, sep[0], sep[1], force=False)
    assert result["daysWritten"] == 2
    # 29 Sep is complete only where local days 29 and 30 cover it: all of it.
    np.testing.assert_allclose(day_values(ws, "fingrid", sep[0]), expected(sep[0]), atol=1e-4)
    last = day_values(ws, "fingrid", sep[1])
    # UTC 21:00-24:00 on 30 Sep is local 1 Oct, which is in the unpublished October archive.
    assert np.isfinite(last[: 21 * 3600]).all() and np.isnan(last[21 * 3600 :]).all()

    serve_fingrid(http, {"2026-09": sep, "2026-10": [date(2026, 10, 1), date(2026, 10, 2)]})
    out = sync(ws, ["fingrid"], lookback_days=60, today=date(2026, 11, 20))
    validate("RefsSyncResult", out)
    res = out["results"][0]
    # The fake archives hold only a few days; every other day of the month has no samples.
    assert all(e["message"].startswith("the published archive has no samples") for e in res["errors"])
    assert not {"2026-09-30", "2026-10-01"} & {e["date"] for e in res["errors"]}
    np.testing.assert_allclose(day_values(ws, "fingrid", sep[1]), expected(sep[1]), atol=1e-4)
    np.testing.assert_allclose(
        day_values(ws, "fingrid", date(2026, 10, 1)), expected(date(2026, 10, 1)), atol=1e-4
    )
    assert res["summary"]["days"] >= 3


def test_sync_only_processes_new_or_changed_archives(ws, http, validate):
    serve_neso(http, {"2026-09": [date(2026, 9, 30)], "2026-10": [date(2026, 10, 1)]})
    first = sync(ws, ["gb_neso"], lookback_days=45, today=date(2026, 11, 1))
    validate("RefsSyncResult", first)
    assert first["results"][0]["daysWritten"] == 2
    downloads = len(http.downloads)

    second = sync(ws, ["gb_neso"], lookback_days=45, today=date(2026, 11, 1))
    assert second["results"][0]["daysWritten"] == 0 and len(http.downloads) == downloads

    serve_neso(http, {"2026-09": [date(2026, 9, 30)], "2026-10": [date(2026, 10, 1)]}, modified="2026-11-20")
    third = sync(ws, ["gb_neso"], lookback_days=45, today=date(2026, 11, 1))
    assert third["results"][0]["daysSkipped"] > 0, "a republished archive is re-read but unchanged days stay"


def test_sync_isolates_a_failing_source(ws, http, validate):
    serve_neso(http, {"2026-10": [date(2026, 10, 1)]})
    http.routes[DATASET_PAGE] = b"<html>maintenance</html>"
    out = sync(ws, None, lookback_days=40, today=date(2026, 11, 1))
    validate("RefsSyncResult", out)
    by_source = {r["source"]: r for r in out["results"]}
    assert by_source["gb_neso"]["daysWritten"] == 1
    assert by_source["fingrid"]["errors"][0]["date"] is None
    assert "no embedded file list" in by_source["fingrid"]["errors"][0]["message"]


def test_concurrent_writers_are_refused(ws, http):
    serve_neso(http, {"2026-10": [date(2026, 10, 1)]})
    with ws.lock("gb_neso"), pytest.raises(GridRefsError, match="another gridrefs process"):
        ingest_range("gb_neso", ws, date(2026, 10, 1), date(2026, 10, 1), force=False)


def test_unknown_source_and_bad_range_are_bad_input(ws):
    with pytest.raises(GridRefsError) as err:
        ingest_range("nope", ws, date(2026, 10, 1), date(2026, 10, 1), force=False)
    assert err.value.exit_code == 2
    with pytest.raises(GridRefsError) as err:
        ingest_range("gb_neso", ws, date(2026, 10, 2), date(2026, 10, 1), force=False)
    assert err.value.exit_code == 2


def test_install_sample_merges_without_replacing(ws, validate):
    first = install_sample(ws)
    validate("RefsIngestResult", first)
    assert (first["source"], first["daysWritten"], first["daysSkipped"]) == ("gb_neso", 1, 0)
    sample_index = json.loads((FIXTURES.parent.parent / "fixtures/sample/gb_neso/index.json").read_text())
    installed = json.loads((ws.refs_dir / "gb_neso" / "index.json").read_text())
    assert installed["days"] == sample_index["days"]
    second = install_sample(ws)
    assert (second["daysWritten"], second["daysSkipped"]) == (0, 1)
    listing = list_sources(ws)
    validate("RefsListResult", listing)
    gb = next(s for s in listing["sources"] if s["source"] == "gb_neso")
    assert gb["days"] == 1 and gb["coverageStartUtc"] == "2026-10-15T00:00:00Z"


def test_committed_sample_is_a_valid_real_day(validate):
    root = FIXTURES.parent.parent / "fixtures" / "sample" / "gb_neso"
    index = json.loads((root / "index.json").read_text())
    validate("RefSourceIndex", index)
    import hashlib

    for day in index["days"]:
        data = (root / day["file"]).read_bytes()
        assert hashlib.sha256(data).hexdigest() == day["sha256"]
        values = np.frombuffer(data, dtype="<f4")
        assert values.size == SAMPLES_PER_DAY
        assert np.nanmin(values) > 49.5 and np.nanmax(values) < 50.5
        assert np.nanstd(values) > 0.01, "real grid frequency wanders"
    assert date.fromisoformat(index["days"][0]["date"]) + timedelta(days=0) == date(2026, 10, 15)
