import hashlib
import json
import struct
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest
from jsonschema import Draft202012Validator
from scipy.io import wavfile

from ear_witness_enf import synth

SCHEMA_PATH = Path(__file__).resolve().parents[2] / "contracts" / "engine.schema.json"


@pytest.fixture(scope="session")
def schema() -> dict:
    return json.loads(SCHEMA_PATH.read_text())


@pytest.fixture(scope="session")
def validate(schema):
    def check(doc: dict, name: str) -> None:
        wrapper = {"$schema": schema["$schema"], "$defs": schema["$defs"], "$ref": f"#/$defs/{name}"}
        errors = sorted(Draft202012Validator(wrapper).iter_errors(doc), key=lambda e: list(e.path))
        assert not errors, "\n".join(f"{list(e.path)}: {e.message}" for e in errors[:10])

    return check


def write_wav(path: Path, samples: np.ndarray, rate: int) -> Path:
    peak = float(np.max(np.abs(samples))) or 1.0
    wavfile.write(path, rate, (samples / peak * 0.8 * 32767).astype(np.int16))
    return path


def png_size(path: Path) -> tuple[int, int]:
    data = path.read_bytes()[:24]
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    return struct.unpack(">II", data[16:24])


REF_DAY0 = datetime(2026, 11, 20, tzinfo=UTC)


def write_refs(
    root: Path,
    series: np.ndarray,
    source: str = "synthetic_grid",
    nominal: int = 50,
    day0: datetime = REF_DAY0,
) -> Path:
    """A reference source in the on-disk format: whole UTC days of float32 per-second values."""
    src = root / source
    days = []
    for d in range(len(series) // 86400):
        date = (day0 + timedelta(days=d)).date().isoformat()
        rel = f"{date[:4]}/{date}.f32"
        arr = series[d * 86400 : (d + 1) * 86400].astype("<f4")
        (src / rel).parent.mkdir(parents=True, exist_ok=True)
        arr.tofile(src / rel)
        days.append(
            {
                "date": date,
                "file": rel,
                "samples": 86400,
                "validRatio": float(np.isfinite(arr).mean()),
                "sha256": hashlib.sha256(arr.tobytes()).hexdigest(),
            }
        )
    index = {
        "formatVersion": 1,
        "source": source,
        "area": "Synthetic",
        "nominalHz": nominal,
        "periodSec": 1,
        "dtype": "float32le",
        "title": "Synthetic reference for tests",
        "url": "https://example.org/synthetic",
        "license": "test fixture",
        "updatedUtc": "2026-11-28T00:00:00Z",
        "days": days,
    }
    (src / "index.json").write_text(json.dumps(index))
    return root


@pytest.fixture(scope="session")
def reference_series() -> np.ndarray:
    """Two days of synthetic 50 Hz grid frequency, one value per second."""
    return synth.wandering_enf(2 * 86400, 50.0, seed=99, per_sec=True)[: 2 * 86400]


@pytest.fixture(scope="session")
def refs_dir(tmp_path_factory, reference_series) -> Path:
    return write_refs(tmp_path_factory.mktemp("refs"), reference_series)
