from __future__ import annotations

from datetime import UTC, datetime

import numpy as np
import pytest

from grid_refs.sources.fingrid import parse_csv as parse_fingrid
from grid_refs.sources.fingrid import parse_dataset_page
from grid_refs.sources.gb_neso import parse_catalogue
from grid_refs.sources.gb_neso import parse_csv as parse_neso

from .conftest import FIXTURES


def epoch(s: str) -> float:
    return datetime.fromisoformat(s).replace(tzinfo=UTC).timestamp()


def test_neso_csv_reads_midnight_rows_without_time_and_month_end():
    sec, hz = parse_neso(FIXTURES / "neso-2026-10-edges.csv")
    assert sec[0] == epoch("2026-10-01T00:00:00")
    assert hz[0] == 50.048
    assert np.all(np.diff(sec[:5]) == 1.0)
    assert sec[-1] == epoch("2026-10-31T23:59:59")
    assert hz[-1] == 49.984


def test_fingrid_dst_end_resolves_the_repeated_hour_from_row_order():
    sec, hz = parse_fingrid(FIXTURES / "fingrid-2025-10-26-dst-end.csv")
    assert len(sec) == 60
    whole = np.floor(sec).astype(np.int64)
    # 02:59:59 EEST, 03:00:00 EEST, 03:59:59 EEST, 03:00:00 EET, 03:59:59 EET, 04:00:00 EET
    expected = [
        "2025-10-25T23:59:59",
        "2025-10-26T00:00:00",
        "2025-10-26T00:59:59",
        "2025-10-26T01:00:00",
        "2025-10-26T01:59:59",
        "2025-10-26T02:00:00",
    ]
    assert [int(whole[i * 10]) for i in range(6)] == [int(epoch(e)) for e in expected]
    assert np.all(np.diff(sec) > 0), "UTC time must be strictly increasing across the fold"
    assert hz[0] == 50.06325


def test_fingrid_dst_start_skips_the_missing_hour():
    sec, _ = parse_fingrid(FIXTURES / "fingrid-2019-03-31-dst-start.csv")
    assert int(sec[0]) == int(epoch("2019-03-31T00:59:59"))  # 02:59:59 EET
    assert int(sec[10]) == int(epoch("2019-03-31T01:00:00"))  # 04:00:00 EEST
    assert sec[11] - sec[10] == pytest.approx(0.1)


def test_neso_catalogue_maps_csv_and_zip_resources_to_months():
    import json

    resources = json.loads((FIXTURES / "neso-package-show.json").read_text())["result"]["resources"]
    archives = parse_catalogue(resources)
    assert [a.month for a in archives] == ["2014-01", "2020-01", "2026-09", "2026-10"]
    by_month = {a.month: a for a in archives}
    assert by_month["2020-01"].filename == "2020-01.zip"
    assert by_month["2026-10"].filename == "2026-10.csv"
    assert by_month["2026-10"].url.endswith("fnew-2026-10.csv")
    assert "2026-11-10" in by_month["2026-10"].version


def test_fingrid_page_lists_archives_including_irregular_old_names():
    archives = parse_dataset_page((FIXTURES / "fingrid-dataset-339.html").read_text())
    assert [a.month for a in archives] == ["2015-01", "2018-12", "2026-08", "2026-09"]
    sep = archives[-1]
    assert sep.url == "https://data.fingrid.fi/files/339/2026/2026-09.7z"
    assert sep.filename == "2026-09.7z"
    assert "65757645" in sep.version


def test_fingrid_drops_an_ambiguous_hour_it_cannot_order(tmp_path):
    path = tmp_path / "day.csv"
    path.write_text("Time,Value\n2025-10-26 03:30:00.000,50.01\n2025-10-26 03:40:00.000,50.02\n")
    sec, hz = parse_fingrid(path)
    assert sec.size == 0 and hz.size == 0
