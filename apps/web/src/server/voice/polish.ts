// Keep in step with services/voice/voice/loudness.py and polish.py; the shared fixture test enforces it.
// The voice filter for the dashboard's preview, so it sounds like a call: VoiceLevel, then VoicePolish.
// Ported here (not called over HTTP) so a preview never takes CPU from live calls.

const RATE = 8000;
const CHUNK = 160; // 20 ms, the chunk VoiceLevel sees on calls

// loudness.py
const FLOOR_RMS = 32768 * 10 ** (-50 / 20);
const TARGET_RMS = 32768 * 10 ** (-20 / 20);
const MIN_GAIN = 0.25;
const MAX_GAIN = 4.0;
const LEVEL_SMOOTHING = 0.3;
const GAIN_SMOOTHING = 0.2;

// polish.py
const THRESHOLD_DB = -20;
const KNEE_DB = 6;
const CEILING = 29204;
const FULL_SCALE = 32768;
const SLOPE = 1 / 3 - 1; // 1 / RATIO - 1
const MAKEUP = 10 ** (6 / 20);
const smoothing = (s: number) => Math.exp(-1 / (s * RATE));
const ATTACK = smoothing(0.005);
const RELEASE = smoothing(0.08);
const LIMIT_RELEASE = smoothing(0.05);

type Biquad = [number, number, number, number, number]; // b0 b1 b2 a1 a2, divided by a0
const biquad = (
  b0: number,
  b1: number,
  b2: number,
  a0: number,
  a1: number,
  a2: number,
): Biquad => [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];

function highpass(freq: number): Biquad {
  const w = (2 * Math.PI * freq) / RATE;
  const alpha = Math.sin(w) / (2 * Math.sqrt(0.5));
  const c = Math.cos(w);
  return biquad(
    (1 + c) / 2,
    -(1 + c),
    (1 + c) / 2,
    1 + alpha,
    -2 * c,
    1 - alpha,
  );
}

function peaking(freq: number, gainDb: number, q: number): Biquad {
  const a = 10 ** (gainDb / 40);
  const w = (2 * Math.PI * freq) / RATE;
  const alpha = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  return biquad(
    1 + alpha * a,
    -2 * c,
    1 - alpha * a,
    1 + alpha / a,
    -2 * c,
    1 - alpha / a,
  );
}

const FILTERS = [highpass(100), peaking(400, 2.5, 1.0), peaking(1800, -3, 1.2)];

const clamp = (x: number, lo: number, hi: number) =>
  Math.min(Math.max(x, lo), hi);

// numpy's rint: halves to even
function rint(x: number): number {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

function level(samples: Int16Array): Int16Array {
  const out = new Int16Array(samples.length);
  let smoothed: number | null = null;
  let gain = 1;
  for (let i = 0; i < samples.length; i += CHUNK) {
    const chunk = samples.subarray(i, i + CHUNK);
    let sum = 0;
    for (const s of chunk) sum += s * s;
    const rms = Math.sqrt(sum / chunk.length);
    if (rms >= FLOOR_RMS) {
      if (smoothed === null) {
        smoothed = rms;
        gain = clamp(TARGET_RMS / rms, MIN_GAIN, MAX_GAIN);
      } else {
        smoothed += LEVEL_SMOOTHING * (rms - smoothed);
        const goal = clamp(TARGET_RMS / smoothed, MIN_GAIN, MAX_GAIN);
        gain += GAIN_SMOOTHING * (goal - gain);
      }
    }
    // astype(int16) truncates toward zero
    for (let j = 0; j < chunk.length; j++)
      out[i + j] = Math.trunc(clamp(chunk[j]! * gain, -32768, 32767));
  }
  return out;
}

function polish(samples: Int16Array): Int16Array {
  const out = new Int16Array(samples.length);
  const z = FILTERS.map(() => [0, 0]);
  let env = 0;
  let limit = 1;
  for (let n = 0; n < samples.length; n++) {
    let x = samples[n]!;
    FILTERS.forEach(([b0, b1, b2, a1, a2], k) => {
      const s = z[k]!;
      const y = b0! * x + s[0]!; // direct form II transposed
      s[0] = b1! * x - a1! * y + s[1]!;
      s[1] = b2! * x - a2! * y;
      x = y;
    });
    const lvl = Math.abs(x) / FULL_SCALE;
    env = lvl + (lvl > env ? ATTACK : RELEASE) * (env - lvl);
    const over = 20 * Math.log10(env + 1e-9) - THRESHOLD_DB;
    if (over > KNEE_DB / 2) x *= 10 ** ((SLOPE * over) / 20);
    else if (over > -KNEE_DB / 2)
      x *= 10 ** ((SLOPE * (over + KNEE_DB / 2) ** 2) / (2 * KNEE_DB) / 20);
    x *= MAKEUP; // after the compressor, so it doesn't compress the boost away
    const need = Math.abs(x) > CEILING ? CEILING / Math.abs(x) : 1;
    limit = need < limit ? need : 1 + LIMIT_RELEASE * (limit - 1);
    out[n] = clamp(rint(x * limit), -CEILING, CEILING);
  }
  return out;
}

export const polishPcm = (samples: Int16Array): Int16Array =>
  polish(level(samples));
