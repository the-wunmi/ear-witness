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


def test_neso_catalogue_drops_urls_off_the_neso_host_or_not_https():
    good = "https://api.neso.energy/dataset/x/resource/a/download/fnew-2026-10.csv"
    resources = [
        {"id": "a", "url": good},
        {"id": "b", "url": "http://api.neso.energy/dataset/x/resource/b/download/fnew-2026-09.csv"},
        {"id": "c", "url": "https://evil.example/fnew-2026-08.csv"},
        {"id": "d", "url": "https://api.neso.energy.evil.example/fnew-2026-07.csv"},
        {"id": "e", "url": "https://user@169.254.169.254/fnew-2026-06.csv"},
        {"id": "f", "url": "file:///etc/fnew-2026-05.csv"},
    ]
    assert [a.url for a in parse_catalogue(resources)] == [good]


def _zip_with(tmp_path, data: bytes):
    import zipfile

    path = tmp_path / "2020-01.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("fnew-2020-1.csv", data)
    return path


def test_neso_zip_reads_its_single_csv(tmp_path):
    from grid_refs.sources.gb_neso import _open_csv

    csv = b"dtm,f\n2020-01-01,50.01\n2020-01-01 00:00:01,49.99\n"
    sec, hz = parse_neso(_open_csv(_zip_with(tmp_path, csv)))
    assert sec[1] - sec[0] == 1.0
    assert hz.tolist() == [50.01, 49.99]


def test_neso_zip_refuses_a_compression_bomb(tmp_path):
    from grid_refs.errors import GridRefsError
    from grid_refs.sources.gb_neso import _open_csv

    with pytest.raises(GridRefsError, match="compression ratio"):
        _open_csv(_zip_with(tmp_path, b"0" * (8 * 1024 * 1024)))


def test_neso_zip_refuses_a_member_over_the_size_cap(tmp_path, monkeypatch):
    from grid_refs.errors import GridRefsError
    from grid_refs.sources import gb_neso

    path = _zip_with(tmp_path, b"dtm,f\n" + b"2020-01-01 00:00:01,50.01\n" * 2000)
    monkeypatch.setattr(gb_neso, "MAX_CSV_BYTES", 1024)
    with pytest.raises(GridRefsError, match="declares"):
        gb_neso._open_csv(path)


def test_neso_zip_stops_reading_once_the_stream_passes_the_cap(tmp_path, monkeypatch):
    import io
    import zipfile

    from grid_refs.errors import GridRefsError
    from grid_refs.sources import gb_neso

    path = _zip_with(tmp_path, b"dtm,f\n2020-01-01,50.0\n")
    monkeypatch.setattr(zipfile.ZipFile, "open", lambda self, info: io.BytesIO(b"x" * 4096))
    monkeypatch.setattr(gb_neso, "MAX_CSV_BYTES", 1024)
    monkeypatch.setattr(gb_neso, "_CHUNK", 256)
    with pytest.raises(GridRefsError, match="expands past"):
        gb_neso._open_csv(path)
