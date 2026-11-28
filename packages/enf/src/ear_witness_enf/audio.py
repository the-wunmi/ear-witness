from dataclasses import dataclass
from math import gcd
from pathlib import Path

import numpy as np
from scipy import signal
from scipy.io import wavfile

from .errors import BadInputError

MIN_SAMPLE_RATE = 400
MIN_DURATION_SEC = 2.0
TARGET_RATE = 1000
# Above this rate the signal is decimated to TARGET_RATE: every harmonic we track sits below 250 Hz.
DECIMATE_ABOVE = 1200


@dataclass(frozen=True)
class Audio:
    samples: np.ndarray
    rate: int
    original_rate: int
    original_samples: int
    clipped_ratio: float

    @property
    def duration_sec(self) -> float:
        return self.original_samples / self.original_rate


def _to_float(data: np.ndarray) -> tuple[np.ndarray, float]:
    """Return float64 samples in [-1, 1] and the fraction of samples at full scale."""
    if data.dtype == np.uint8:
        x = (data.astype(np.float64) - 128.0) / 128.0
    elif np.issubdtype(data.dtype, np.integer):
        x = data.astype(np.float64) / float(np.iinfo(data.dtype).max + 1)
    elif np.issubdtype(data.dtype, np.floating):
        x = data.astype(np.float64)
    else:
        raise BadInputError("unsupported_audio", f"unsupported WAV sample type {data.dtype}")
    if x.ndim == 2:
        x = x.mean(axis=1)
    peak = np.max(np.abs(x)) if x.size else 0.0
    clipped = float(np.mean(np.abs(x) >= 0.999 * peak)) if peak >= 0.99 else 0.0
    return x, clipped


def load_wav(path: Path) -> Audio:
    if not path.is_file():
        raise BadInputError("bad_input", f"input file not found: {path.name}")
    try:
        rate, data = wavfile.read(str(path), mmap=False)
    except (ValueError, OSError, EOFError) as exc:
        raise BadInputError("unsupported_audio", f"not a readable WAV file: {exc}") from exc
    if rate < MIN_SAMPLE_RATE:
        raise BadInputError(
            "unsupported_audio", f"sample rate {rate} Hz is below the minimum {MIN_SAMPLE_RATE} Hz"
        )
    x, clipped = _to_float(np.asarray(data))
    n = x.shape[0]
    if n / rate < MIN_DURATION_SEC:
        raise BadInputError(
            "too_short", f"recording is {n / rate:.2f} s long; at least {MIN_DURATION_SEC:.0f} s is needed"
        )
    if not np.all(np.isfinite(x)):
        raise BadInputError("unsupported_audio", "WAV contains non-finite samples")
    x = x - x.mean()
    out_rate = rate
    if rate > DECIMATE_ABOVE:
        g = gcd(rate, TARGET_RATE)
        x = signal.resample_poly(x, TARGET_RATE // g, rate // g)
        out_rate = TARGET_RATE
    return Audio(samples=x, rate=out_rate, original_rate=rate, original_samples=n, clipped_ratio=clipped)
