"""Regenerates the demo recordings in demo/assets/ (deterministic).

Run with the engine's environment, from the repository root:
    packages/enf/.venv/bin/python demo/make_assets.py

  01-kyiv-claim.flac      4 min, 60 Hz hum: contradicts a "filmed in Kyiv" claim (Ukraine is 50 Hz).
  02-interview-cut.flac  12 min whose hum follows the committed GB reference day (2026-10-15):
                          7 min from 13:20:00 UTC, then 5 min from 13:29:00 UTC, so 2 min are
                          missing at 7:00. The splice is not marked anywhere in the file.
  03-street-battery.flac  2 min of broadband noise with no mains hum.
"""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
from ear_witness_enf import synth
from scipy import signal
from scipy.io import wavfile

ROOT = Path(__file__).resolve().parent.parent
REF_DIR = ROOT / "packages" / "grid-refs" / "fixtures" / "sample" / "gb_neso"
OUT = ROOT / "demo" / "assets"
RATE = 1000


def room_tone(n: int, seed: int, level: float) -> np.ndarray:
    """Low-passed noise, closer to a quiet room than white noise."""
    rng = np.random.default_rng(seed)
    b, a = signal.butter(2, 300, fs=RATE)
    x = signal.lfilter(b, a, rng.normal(0.0, 1.0, n))
    return level * x / np.std(x)


def write_flac(name: str, x: np.ndarray) -> None:
    peak = float(np.max(np.abs(x)))
    pcm = np.round(x / peak * 0.5 * 32767).astype(np.int16)
    wav = OUT / (Path(name).stem + ".wav")
    wavfile.write(wav, RATE, pcm)
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(wav),
            "-map_metadata",
            "-1",
            "-fflags",
            "+bitexact",
            "-c:a",
            "flac",
            "-compression_level",
            "8",
            str(OUT / name),
        ],
        check=True,
    )
    wav.unlink()
    print(f"{name}: {len(x) / RATE:.0f} s, {(OUT / name).stat().st_size / 1e6:.2f} MB")


def main() -> int:
    if shutil.which("ffmpeg") is None:
        print("ffmpeg is required", file=sys.stderr)
        return 1
    OUT.mkdir(parents=True, exist_ok=True)

    s = synth.recording(240, 60.0, seed=60, rate=RATE, amplitude=0.02, noise=0.0)
    write_flac("01-kyiv-claim.flac", s.samples + room_tone(len(s.samples), 1, 0.05))

    index = json.loads((REF_DIR / "index.json").read_text())
    day = index["days"][0]
    ref = np.fromfile(REF_DIR / day["file"], dtype="<f4").astype(np.float64)
    pieces = [(13 * 3600 + 20 * 60, 420, 21), (13 * 3600 + 29 * 60, 300, 22)]
    parts = [
        synth.from_reference(ref, 1.0, start, dur, rate=RATE, seed=seed, amplitude=0.02, noise=0.0).samples
        for start, dur, seed in pieces
    ]
    x = np.concatenate(parts)
    write_flac("02-interview-cut.flac", x + room_tone(len(x), 2, 0.05))

    write_flac("03-street-battery.flac", room_tone(120 * RATE, 3, 0.05))
    return 0


if __name__ == "__main__":
    sys.exit(main())
