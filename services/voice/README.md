# Voice service

Runs the voice agent: browser audio in, the agent's spoken reply out. Built on [Pipecat](https://docs.pipecat.ai).

## Run

```
uv sync
uv run python -m voice.bot -t webrtc     # then open http://localhost:7860/client
uv run pytest                            # tests, no network
uv run ruff check . && uv run ruff format --check .
```

Keys go in the repo root `.env` (see `.env.example`). To talk to an agent made in the dashboard, set `AGENT_ID` to
its id (from its URL, `/agents/<id>`) with the dashboard running; the bot fetches its config at the start of each call.

## One call, end to end

1. **Talk page** (`voice/web/`, served at `/client` in place of Pipecat's prebuilt console): pick a voice and a
   speed, press Connect. The page sends
   `{voice, speed}` to the runner's `/start`; the runner hands it to the bot as `runner_args.body`.
2. **Bot** (`voice/bot.py`): loads the agent config, checks the browser's choice (`tts_for_call`), and builds
   the pipeline. The agent's greeting is spoken first.
3. **Pipeline** (`voice/pipeline.py`), in order:
   mic → speech-to-text → user aggregator → context builder → LLM → TTS → speaker → assistant aggregator.
   - Speech-to-text: ElevenLabs Scribe v2 realtime (Soniox if no ElevenLabs key). Scribe decides where the
     caller's utterance ends (`TURN_SILENCE_SECS` of silence); its first partial text starts the caller's turn
     and interrupts the agent.
   - Context builder (`voice/context.py`, `voice/prompts.py`): rebuilds the LLM prompt every turn, including
     the spoken-style rules that keep replies sounding like a person on the phone.
   - LLM: Sarvam Gemma 4, with a `set_language` tool to switch Telugu ↔ Hindi mid-call.
4. **Latency** (`voice/metrics.py`): an observer times each turn from when the caller stopped speaking (a local
   VAD, used only for timing) to the final transcript, the LLM's first token, the TTS's first audio and the reply
   playing. The talk page shows the latest turn; `LatencyObserver.turns` keeps them all for the call record.

## Files

| File | What it is |
|---|---|
| `voice/bot.py` | Entry point: one call per browser connection |
| `voice/pipeline.py` | The pipeline, speech-to-text and LLM setup |
| `voice/tts.py` | TTS vendors: one adapter per vendor |
| `voice/voices.py` | The voice catalogue the dropdown shows (Sarvam ids from `packages/voice-catalog`) |
| `voice/talk_page.py`, `voice/web/` | The talk page and its `/api/voices` endpoint |
| `voice/config.py` | Agent config model (mirrors `packages/agent-config`) and loader (dashboard by `AGENT_ID`, or a file) |
| `voice/context.py`, `voice/prompts.py` | What the LLM sees |
| `voice/metrics.py` | Per-turn latency, sent to the talk page |
| `voice/recorder.py` | Debug: `RECORD_STT_AUDIO=1` saves the audio reaching speech-to-text |
| `agents/demo.json` | The agent the bot runs by default (`AGENT_CONFIG` overrides) |

## Adding a TTS vendor

Vendors differ in what their API lets us control (speed range, pitch, sample rate). Each one is an adapter in
`voice/tts.py`:

1. Write a builder `(voice_id, language, speed) -> TTSService` that maps our settings onto that vendor's API.
2. Add a `Provider(speed_range=..., build=...)` entry to `PROVIDERS`. Use `speed_range=None` if the vendor has
   no speed control: the page then disables the slider for its voices.
3. Add its voices to `VOICES` in `voice/voices.py`. They appear in the dropdown under their own group.
4. Add `"<vendor>"` to `VoiceRef.provider` in `voice/config.py` and `packages/agent-config/index.ts`.
