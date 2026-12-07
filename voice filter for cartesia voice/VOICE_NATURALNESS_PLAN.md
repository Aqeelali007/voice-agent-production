# Plan: make the Cartesia agent voice sound natural (Outpero-style)

Hand-off for Claude Code working in the voice-agent production repo.
Goal: the agent's voice should sound calm, steady and human on a phone call, like Outpero's
Cartesia clones, **without adding noticeable latency**.

---

## 0. Background: what we measured (don't redo, just use)

We compared a ~9 s clip of our Cartesia clone against a ~9.5 s clip of Outpero's male Cartesia
clone (same gender, both from Cartesia). Findings:

| Metric | Ours | Outpero | Fix lives in |
|---|---|---|---|
| Pitch movement (SD, semitones) | 5.0 | 2.0 | **Re-clone** (section 5) |
| Big pitch jumps ≥3 st | 1.6 per s | 0.5 per s | Re-clone |
| Highest pitch in a phrase above median | +14 to +17 st | +3 to +5 st | Re-clone |
| Vocal fry (voiced frames <90 Hz) | 25% | 0.9% | Re-clone |
| HNR / jitter / shimmer | 10.2 dB / 3.0% / 12.5% | 11.6 dB / 2.2% / 9.5% | Re-clone |
| Phrases per 10 s / pauses | 2.4, one 0.18 s pause | 5.3, four 0.30–0.38 s pauses | **Text + TTS config** (sections 3–4) |
| Time spent talking | 91% | 66% | Text + TTS config |
| Phrase endings | run-on, stays high | 4 of 5 fall 2–4 st/s | Text (full stops, no "!") + re-clone |
| Loudness / peak | −24.7 LUFS / −9.2 dBFS | −15.8 LUFS / −0.4 dBFS | **Live filter** (section 2) |
| Output format | 48 kHz stereo | 8 kHz mono | Live filter / TTS config |

What Outpero does (seen in their app's config):
- Cartesia clones with a **per-voice default speed of 0.85–0.9** (P09 0.85, P01/P02 0.9).
- A **background ambience bed** (call-centre by default) mixed at 40% of their volume scale, "kept below the voice".
- A hidden **speaking-style layer added to every prompt** ("speaking style, turn-taking and language rules").
  Turning it off "can sound more robotic", in their words.
- Script steps are guidance plus an example line ("For example you might say: …"), not fixed lines.

Key principle: **the clone's delivery comes from its source recording.** Cartesia's docs: the clone
picks up the clip's mood, and tone, pacing and energy carry over. Emotion = none means "infer from the transcript", not
"flat". So pitch and fry are fixed by re-cloning, not by DSP. A live pitch-flattening filter is
**out of scope**: it adds 30–60 ms and audible vocoder artifacts.

---

## 1. Discover first (no code changes yet)

Before writing anything, find and write down in this plan's PR description:
1. Framework: Pipecat / LiveKit Agents / Vapi-style custom / own websocket code? Language?
2. Where TTS audio enters the pipeline: the exact class/function that receives Cartesia chunks.
3. Cartesia request settings in use: model id (`sonic-3`, `sonic-3.5`, …), `output_format`
   (container, encoding, sample_rate), `generation_config` (speed/emotion/volume), voice id.
4. Outbound telephony format: provider (Twilio/Plivo/Exotel/SIP/WebRTC), codec and sample rate
   (e.g. 8 kHz μ-law, 20 ms frames), and who does the resample/encode today.
5. How interruption (barge-in) is handled: what flushes the TTS audio buffer.
6. How the LLM output is split into TTS requests (per sentence? streamed tokens?).

If anything here contradicts the plan below, adapt the plan and note why.

---

## 2. Live output filter ("voice polish" stage)

A per-call, stateful, streaming DSP stage between Cartesia's output and the telephony encoder.

### 2.1 Requirements
- **Added algorithmic latency ≤ 5 ms** (only the limiter's look-ahead).
- **CPU: p99 < 1 ms per 20 ms frame per call** on the production machine.
- **Chunk-boundary safe:** filter state (biquad `zi`, compressor envelope, limiter delay line,
  ambience read position) carries across chunks. Processing a clip in one go vs in random
  10–80 ms chunks must give identical output (max abs diff < 1e-5).
- One instance per call. Never share state between calls.
- No per-frame memory allocations in the hot path; vectorised numpy (Python) or equivalent.
- Feature flag per agent/voice: `voice_polish.enabled`, and every parameter below in config,
  not hard-coded.

### 2.2 Input format
Prefer asking Cartesia for raw linear PCM **at the telephony rate** (`pcm_s16le` or
`pcm_f32le`, 8000 Hz if the line is 8 kHz) so no resampler is needed. If the provider wants
μ-law/A-law, encode **after** the filter. If a resample is unavoidable, use a low-latency
polyphase resampler (≤ 3 ms delay), never an FFT/offline one. Mono only.

### 2.3 Processing chain (in this order; starting values, tune by measurement)
1. **High-pass**: 2nd-order Butterworth, 100 Hz (removes rumble, tightens the low end).
2. **Warmth**: peaking EQ +2.5 dB at 400 Hz, Q 1.0.
3. **Harshness cut**: peaking EQ −3 dB at 1.8 kHz, Q 1.2 (range −2…−6 dB; tune per voice).
4. **Static gain**: per-voice make-up gain to bring speech to about −16 LUFS. Calibrate offline
   per voice (ours measured −24.7 LUFS, so roughly +8.5 dB). Store as `polish.gain_db` per voice.
5. **Compressor**: threshold −20 dBFS, ratio 3:1, attack 5 ms, release 80 ms, soft knee 6 dB.
6. **Look-ahead limiter**: ceiling −1.0 dBFS, look-ahead 2 ms, release 50 ms. Nothing above
   −1 dBFS may leave this stage.
7. **Ambience mix** (see 2.4).
8. Hand off to the existing encoder (μ-law, 20 ms frames, etc.).

**Do NOT use** ffmpeg `loudnorm`, two-pass loudness normalisation, or any look-ahead > 5 ms.
`loudnorm` in dynamic mode buffers about 3 s.

### 2.4 Ambience bed
- Loopable 30–60 s files per preset: `office`, `call_center`, `quiet_room` (royalty-free or
  self-recorded; mono, same sample rate as the line, crossfaded loop point).
- Level: bed RMS about **30 dB below active-speech RMS** (start −30, allow −26…−34 in config).
- **It runs on the outbound frame clock, not on TTS arrival.** The mixer emits a frame every
  20 ms: TTS audio from the buffer if any, otherwise silence, **plus the bed always**. So the bed
  continues smoothly through gaps, LLM thinking time and after barge-in flushes.
- Barge-in: flush the TTS buffer with a 5–10 ms fade-out (no click), and keep the bed running.
- Optional: duck the bed by 3 dB while the agent speaks (attack 50 ms, release 300 ms).
- Config: `ambience.preset`, `ambience.level_db`, `ambience.enabled`.

### 2.5 Where to put it
- Pipecat: a `FrameProcessor` after the TTS service that transforms `TTSAudioRawFrame`s, plus the
  bed mixed in at the output transport (or a mixer processor driven by the transport clock).
- LiveKit Agents: wrap the TTS stream / audio output so frames pass through the processor; bed via
  the output mixer.
- Custom pipeline: one class `VoicePolish(sample_rate, config)` with
  `process(chunk) -> chunk`, `flush(fade_ms)`, `reset()`, plus a `FrameMixer` on the send loop.

---

## 3. Cartesia request settings (zero-latency changes)

- `generation_config.speed`: **0.88** to start (try 0.85–0.9; Outpero uses 0.85 for its male voice).
  Make it per-voice config (`voices.<id>.speed`), like Outpero's `default_speed`.
- `generation_config.emotion`: **`"neutral"`** (or `"calm"`). **Never leave it unset**: unset
  means the model infers emotion from the text. Cartesia lists neutral and calm among the
  emotions with the best results.
- `generation_config.volume`: leave at 1.0; loudness is handled in the filter.
- Model: stay on the current Sonic 3.x model; record which one in config. Note: clip length used
  for cloning depends on the model version (section 5).
- `output_format`: raw linear PCM, mono, at the line's sample rate (section 2.2).
- Optional pauses: Cartesia supports a `break` tag in the transcript. Check the exact syntax in
  docs.cartesia.ai (SSML tags page) before using it. Only add it if section 4 alone doesn't give
  pauses of about 0.3 s between sentences.

---

## 4. Text layer (the LLM's output that goes to TTS)

Add a "spoken style" block to the agent's system prompt (Outpero's equivalent is on by default):
- One idea per sentence; usually 6–14 words. End statements with a full stop.
- **No exclamation marks.** No emojis, lists, bullets, markdown or brackets.
- Contractions and small acknowledgements ("Got it.", "Okay.", "Haan ji.") at the start of
  replies, not in the middle of sentences. Use them sparingly, no more than one per turn.
- Numbers, times, prices and dates written as spoken ("seven thirty", "two thousand rupees").
- Ask one question per turn, and end the turn after the question.

Also add a tiny text sanitiser just before TTS (deterministic, <1 ms): replace `!` with `.`,
strip markdown/emojis, collapse whitespace, and split on sentence boundaries if the pipeline
doesn't already. Make this sanitiser configurable too.

Script steps for agents should be written as "what to do + For example you might say: '…'"
(guidance + example line), not fixed lines, except the opening greeting.

---

## 5. Re-clone the voice (human task; Claude Code just documents it in the repo)

DSP can't remove the excited melody or the vocal fry; they're baked into the clone. Record a new
source clip:
- **Length:** 30–60 s. Only Sonic 3.6+ uses up to 60 s; older models use only the first 10 s,
  so the first 10 s must already be the target delivery.
- **Delivery:** a relaxed support agent on their 50th call. Statements fall at the end.
  About one stressed word per sentence, small lifts (≤ 3–5 semitones). About 0.3 s pauses
  between sentences. No over-enunciation, no "radio voice", no smiling upward endings.
- **No trailing off into a croak** at sentence ends: keep enough breath to finish in the normal voice.
- Quiet room, no echo, one speaker, mic 15–20 cm away, no music.
- Clone with the same language as the recording. Name it with a version (e.g. `agent-male-v2`).

Acceptance targets for a generated 15–20 s test sentence from the new clone (measured with the
analysis scripts in section 6, at speed 0.88 and emotion neutral):

| Metric | Target |
|---|---|
| Pitch SD (syllables) | ≤ 2.5 st |
| Big pitch jumps ≥3 st | ≤ 0.7 per s |
| Vocal fry % | < 2% |
| Speech ratio (talking time) | 65–75% |
| Phrases per 10 s | 4–6 |

---

## 6. Testing & measurement

1. **Unit tests**
   - Chunk invariance: whole-clip vs random-chunk processing, max abs diff < 1e-5.
   - No sample above −1 dBFS after the limiter (full-scale sine sweep + speech input).
   - Flush/barge-in: no discontinuity > −40 dBFS click energy at the cut; bed continues.
   - Silence in → bed only out, at configured level ±1 dB.
2. **Latency benchmark** (script in `scripts/bench_voice_polish.*`)
   - 10,000 frames of 20 ms through the chain: report mean/p99 processing time per frame.
   - Measure the added algorithmic delay with an impulse (should equal the limiter look-ahead,
     2 ms).
   - End-to-end: time-to-first-audio-byte before vs after, over 50 test turns (expect +≤5 ms).
   - Concurrency: run N parallel calls (N = expected peak) and confirm p99 stays < 1 ms per frame.
3. **Offline quality check** with the provided scripts (`analyze.py`, `deep.py`; need
   `librosa`, `praat-parselmouth`, `numpy`, `scipy`):
   - `python analyze.py file.wav`: pitch stats, jitter/shimmer/HNR, spectrum tilt, LUFS-related levels.
   - `python deep.py file.wav`: phrases, pitch jumps, vocal fry %, speech ratio, rhythm.
   - Targets after the filter: integrated loudness −16 ± 1 LUFS (check with
     `ffmpeg -af ebur128=peak=true`), true peak ≤ −1 dBFS, output mono at the line rate.
   - Record a test call before and after; store the WAVs + metrics in `docs/voice-qa/` for
     comparison.
4. **A/B rollout**
   - Feature flag on one agent first. Listen to 10 real calls with polish on vs off.
   - Then turn on for all voices, each with its own calibrated `gain_db` and `speed`.

---

## 7. Out of scope (do not build)
- Live pitch flattening / pitch-shifting / vocoder resynthesis (30–60 ms + audible artifacts).
- Inserting silence in the audio stream to create pauses (it shifts every later sample later;
  pauses come from text + speed + optional `break` tags instead).
- Changing STT, turn-taking or LLM vendor.

## 8. Deliverables checklist
- [ ] Discovery notes (section 1) in the PR description
- [ ] `VoicePolish` stage + ambience mixer + config schema + feature flag
- [ ] Cartesia config: per-voice speed, emotion `neutral`, PCM output at the line rate
- [ ] Spoken-style prompt block + pre-TTS text sanitiser
- [ ] Unit tests + latency benchmark results (numbers pasted in the PR)
- [ ] Before/after test-call WAVs and metrics in `docs/voice-qa/`
- [ ] `docs/voice-cloning.md` with the re-clone recipe and acceptance targets (section 5)
