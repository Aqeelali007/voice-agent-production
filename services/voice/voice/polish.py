"""The optional "voice filter": EQ, a gentle compressor, make-up gain and a peak limiter on the agent's voice
after VoiceLevel, so every voice sounds calmer and steadier. Sample by sample with state kept across chunks
(and interruptions), no look-ahead: it adds no delay and no chunk-size dependence."""

import math

import numpy as np
from pipecat.frames.frames import Frame, TTSAudioRawFrame
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

from voice.tts import SAMPLE_RATE

HIGHPASS_HZ = 100.0  # 2nd-order Butterworth: rumble and pops out
EQ = [(400.0, 2.5, 1.0), (1800.0, -3.0, 1.2)]  # peaking (Hz, dB, Q): a little body, less harshness
MAKEUP_DB = 6.0  # after the compressor: speech from VoiceLevel (about -20 dBFS RMS) leaves near -16
THRESHOLD_DB, RATIO, KNEE_DB = -20.0, 3.0, 6.0
ATTACK_S, RELEASE_S = 0.005, 0.08
CEILING = 29204.0  # -1 dBFS, rounded down so int16 rounding can never pass it
LIMITER_RELEASE_S = 0.05
_FULL_SCALE = 32768.0


def _biquad(b0, b1, b2, a0, a1, a2):
    return (b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0)


def _highpass(freq):
    w = 2 * math.pi * freq / SAMPLE_RATE
    alpha = math.sin(w) / (2 * math.sqrt(0.5))  # Q = 1/sqrt(2)
    c = math.cos(w)
    return _biquad((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha)


def _peaking(freq, gain_db, q):
    a = 10 ** (gain_db / 40)
    w = 2 * math.pi * freq / SAMPLE_RATE
    alpha = math.sin(w) / (2 * q)
    c = math.cos(w)
    return _biquad(1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a)


def _smoothing(seconds):
    return math.exp(-1 / (seconds * SAMPLE_RATE))


_FILTERS = [_highpass(HIGHPASS_HZ), *(_peaking(*e) for e in EQ)]
_MAKEUP = 10 ** (MAKEUP_DB / 20)
_ATTACK, _RELEASE, _LIMIT_RELEASE = _smoothing(ATTACK_S), _smoothing(RELEASE_S), _smoothing(LIMITER_RELEASE_S)
_SLOPE = 1 / RATIO - 1


class VoicePolish(FrameProcessor):
    """After VoiceLevel: polishes every chunk of speech audio. Other frames pass untouched."""

    def __init__(self):
        super().__init__()
        self._z = [[0.0, 0.0] for _ in _FILTERS]  # direct form II transposed, per filter
        self._env = 0.0  # compressor level detector, in full-scale units 0..1
        self._limit = 1.0  # limiter gain

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, TTSAudioRawFrame) and direction == FrameDirection.DOWNSTREAM:
            frame.audio = self._polish(frame.audio)
        await self.push_frame(frame, direction)

    def _polish(self, audio: bytes) -> bytes:
        if len(audio) < 2 or len(audio) % 2:
            return audio  # not whole 16-bit samples: passing it on beats breaking the call
        out = []
        (a0, a1, a2, a3, a4), (b0, b1, b2, b3, b4), (c0, c1, c2, c3, c4) = _FILTERS
        (p1, p2), (q1, q2), (r1, r2) = self._z
        env, limit = self._env, self._limit
        for x in np.frombuffer(audio, dtype=np.int16).tolist():
            y = a0 * x + p1  # the three biquads, unrolled: this loop must stay well under a millisecond
            p1, p2 = a1 * x - a3 * y + p2, a2 * x - a4 * y
            x = b0 * y + q1
            q1, q2 = b1 * y - b3 * x + q2, b2 * y - b4 * x
            y = c0 * x + r1
            r1, r2 = c1 * x - c3 * y + r2, c2 * x - c4 * y
            x = y
            level = abs(x) / _FULL_SCALE
            coef = _ATTACK if level > env else _RELEASE
            env = level + coef * (env - level)
            over = 20 * math.log10(env + 1e-9) - THRESHOLD_DB
            if over > KNEE_DB / 2:
                x *= 10 ** (_SLOPE * over / 20)
            elif over > -KNEE_DB / 2:
                x *= 10 ** (_SLOPE * (over + KNEE_DB / 2) ** 2 / (2 * KNEE_DB) / 20)
            x *= _MAKEUP  # after the compressor, so it doesn't just compress the boost away
            need = CEILING / abs(x) if abs(x) > CEILING else 1.0
            limit = need if need < limit else 1.0 + _LIMIT_RELEASE * (limit - 1.0)
            out.append(x * limit)
        self._z = [[p1, p2], [q1, q2], [r1, r2]]
        self._env, self._limit = env, limit
        return np.clip(np.rint(out), -CEILING, CEILING).astype(np.int16).tobytes()
