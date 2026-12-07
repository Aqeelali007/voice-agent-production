"""Times VoicePolish on 20 ms frames (the real-time budget is 20 ms each; the target is p99 under 1 ms).
Run from services/voice: uv run python -m scripts.bench_voice_polish"""

import time

import numpy as np

from voice.polish import VoicePolish

FRAMES, SAMPLES = 10_000, 160
rng = np.random.default_rng(0)
polish = VoicePolish()
times = []
for _ in range(FRAMES):
    audio = (rng.standard_normal(SAMPLES) * 5000).astype(np.int16).tobytes()
    start = time.perf_counter()
    polish._polish(audio)
    times.append((time.perf_counter() - start) * 1000)
print(f"mean {np.mean(times):.3f} ms/frame, p99 {np.percentile(times, 99):.3f} ms/frame")
