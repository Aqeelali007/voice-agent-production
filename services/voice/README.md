# Voice service

Runs a voice agent's calls: browser audio in, the agent's spoken reply out, following the agent's call flow.
Built on [Pipecat](https://docs.pipecat.ai) and [Pipecat Flows](https://docs.pipecat.ai/guides/features/pipecat-flows).

## Run

```
uv sync
uv run python -m voice.bot -t webrtc     # then test an agent from its Test page in the dashboard
uv run pytest                            # tests, no network
uv run ruff check . && uv run ruff format --check .
```

Keys and settings go in the repo root `.env` (see `.env.example`). Calls need the dashboard running
(`DASHBOARD_URL`, default http://localhost:3000) and the same `RUNTIME_SECRET` on both sides.

## One call, end to end

1. **Test page** (an agent's Test page in the dashboard): the dashboard signs a session token (workspace, user,
   agent, draft version; one hour), and the page connects straight to this runtime: `POST /start` with
   `{session, mode, language}`, which the runner hands to the bot as `runner_args.body`. Mode `voice` uses the mic,
   speech-to-text and TTS; mode `text` sends typed messages (RTVI `send-text`), skips speech-to-text and uses a
   silent TTS, so only the LLM is paid for.
2. **Events**: the call's events go to the page as RTVI server messages, in order: `heard` and `said` (from
   `CallReporter`s after speech-to-text and after the TTS, so both modes report alike), `step`, `collected`,
   `tool`, `knowledge`, `language`, `language_error`, `ended`, `backchannel` (voice/flow.py), and each turn's `latency`. The call starts when the
   browser is ready (RTVI `on_client_ready`), so nothing said before then is lost.
3. **Bot** (`voice/bot.py`): checks the token (`voice/runtime_api.py`), fetches the version's spec and business
   facts from the dashboard, compiles the call flow (`voice/flow.py`) and runs it with Pipecat Flows. The
   greeting is spoken word for word, then the call waits for the caller.
4. **Pipeline** (`voice/pipeline.py`), in order:
   mic → speech-to-text → user aggregator → context builder → LLM → TTS → speaker → assistant aggregator.
   - Speech-to-text: Sonex Labs when `SONEX_API_KEY` is set (the founder's choice, 2026-11-15;
     `voice/sonex.py`, since Sonex's Pipecat plugin is TTS only). It streams all the caller's audio and sends
     a final transcript per utterance. A final releases the turn immediately once VAD has stopped hearing
     speech; Smart Turn (`VAD_PARAMS`, `SMART_TURN_PARAMS`) remains a bounded fallback for a missing final or a
     final that arrives while the caller is still continuing. Without it, ElevenLabs Scribe v2 realtime hears all the caller's audio, and the turn is
     decided locally and only then committed (see "Turn-taking" below); Soniox is the last fallback.
   - Context builder (`voice/context.py`, `voice/prompts.py`): rebuilds the prompt before every LLM call for
     the step the call is in: rules, AI disclosure, the agent's role, how to talk, the language policy,
     business facts, the step's task and what the caller has given so far. Older history is bounded to
     32,000 characters; the system/current-node instructions and latest caller turn are preserved.
   - LLM: Sarvam Gemma 4. Its functions are the current step's ways out (see below), plus `search_knowledge`
     (queries in English) and `set_language` when the agent's language policy allows switching.
   - TTS: the spec's voice with its speed, pitch (Sarvam v4-flash) or expressiveness (Sarvam v3).
   - Language: the call's state keeps the agent's primary language, the one chosen in the test console
     (`language` in the start request, applied when the browser is ready, or the RTVI client message
     `set-language` during the call) and the one the agent detected (`set_language`). Nothing is chosen unless
     the tester picks a language; a choice wins over detection and stays for the call, and the console sends it
     again when it reconnects. On a switch, a `LanguageSync` in front of the STT updates it before its next frame,
     and one in front of the TTS at the next reply or line, so a reply under way finishes in its language; the
     prompt follows at the next turn. Scribe reconnects in the new language through Pipecat's STT reconnect: after
     the caller's turn, with the audio meanwhile held and replayed in order. Sonex has no language setting (it
     detects the language itself), so it gets no update; Soniox gets the new language as its first hint, keeping
     the others. A reconnect that fails is a `language_error` event; choosing a language again retries it.
5. **Dashboard API** (`/api/runtime/*`, with the session token): knowledge search and tool runs happen in the
   dashboard, inside the call's own workspace; tool credentials never reach the runtime.
6. **Scenario tests** (`voice/scenarios.py`): the dashboard's Test page can run every test scenario in the spec.
   For each, it calls `POST /scenarios/run` with `{session, scenario}`. The runtime plays it as a text-mode call through
   the same flow and LLM, with an LLM playing the caller and another standing in for the business's systems, so
   tools never touch anything real. It returns the call's events, and the dashboard judges them.
7. **Latency** (`voice/metrics.py`): an observer times each turn from when the caller stopped speaking to the
   final transcript, the LLM's first token, the TTS's first audio and the reply playing. An additive trace
   records VAD/STT/turn-release, each LLM request's provider TTFT, function boundaries, TTS and playback
   without transcript text, tool payloads, results or credentials. Call analytics labels tool/function turns.
8. **Call history** (`RuntimeApi.report_call`): when the browser is ready, the bot reports the call's start
   (`POST /api/runtime/call`); when it ends, what happened (`PATCH`: status, language, outcome, saved details,
   events, each turn's latency). A report that can't be saved is logged and never breaks the call.

## Turn-taking (`voice/pipeline.py`)

With Scribe, all of the caller's audio streams to it, silence included, and the caller's turn is decided here:

1. **Silero VAD** (`VAD_PARAMS`) hears the caller start (0.15 s of speech at confidence 0.6 and volume 0.7) and
   stop (0.25 s quiet). A start interrupts the agent; a start or a transcript opens the caller's turn.
2. **Smart Turn v3** (local, about 60 ms) judges at each stop whether the caller is done. If it says not yet,
   the turn ends anyway after 1.5 s of silence (`MAX_TURN_SILENCE_SECS`).
3. Only then does `SmartTurnCommit` send a `CommitTranscriptFrame` up to `TurnCommitElevenLabsSTT`, which
   commits Scribe's transcript. Pipecat's own manual mode commits at every pause the VAD hears, which splits
   sentences. The turn ends when that transcript arrives; if the caller goes on first, the next decision
   commits again.

The VAD's stop time is the trade-off. Simulated on 2026-11-12 with no API calls (Pipecat's own VAD and Smart Turn
code on the prototype's synthetic Telugu caller audio, Scribe modelled): the commit goes out 0.40 s after the
caller stops, but Smart Turn called most pauses "done", even mid-sentence (it doesn't list Telugu among its
languages), so at 0.25 s most pauses over 0.3 s would end the caller's turn. A 0.7 s stop commits after 0.84 s
and cut off 1 of 12 test turns; 0.8 s after 0.94 s, none. Details: tasks/todo.md, Checkpoint D.

## Speech delivery (`voice/speech.py`)

The spec's optional `speech` settings (`AgentSpec.effective_speech` gives the defaults when there are none:
backchannels off, 3 s, 8 s; pace matching on; no honorific or pronunciations) and fixed rules. Tests:
`tests/test_speech.py`, all simulated.

- **Only the words are said** (`SpokenText`, between the LLM and the TTS): `[Warm tone]`, `(smiling)`,
  `*laughs*`, markdown symbols and emojis are dropped from the streamed reply, however it's split, so the
  voice, the `said` events and the context never get them. Digits, commas and `।` stay, and round brackets
  with a number in them keep their words ("(2 adults and 1 child)"). A bracket or `*` not yet closed holds
  the voice back only until the sentence ends or 40 characters follow; then it's a stray symbol ("Dial *123#")
  and only the symbol is dropped.
- **Pronunciations**: each `word` is sent to the voice as its `say_as` (whole words, any case), through the
  TTS's `text_transforms`, which Pipecat applies to the voice's text only; transcript and context keep the word.
- **Prompt** (`voice/prompts.py`, `voice/context.py`): length fits the need (a word or two to a full
  answer), an acknowledgement only when the caller gave something that matters and about one reply in two or
  three, sparing discourse markers, the honorific. A "This reply" section adds, when they apply: the agent's
  last three replies' first three words (start differently), a note when the caller's turn interrupted the
  agent (drop it, answer them; a two- or three-word acknowledgement only if it fits), and the caller's pace.
  The barge-in note adds no audio and no delay: the reply comes when the turn ends, which already needs the
  VAD's 0.25 s of quiet and Smart Turn (or 1.5 s of silence), so it never follows less than 300 ms of quiet.
- **Caller pace** (`CallerPace`, `PaceSync`): each final transcript's characters per second of VAD speech,
  against an everyday pace for the language, averaged over turns (half weight on the newest; nothing before 2
  turns; turns under 1 s ignored). The voice follows half the difference, at most 10% either side of the
  spec's speed and within the provider's range, set at the start of the next reply when it moves 0.05 or
  more: Sarvam's `pace` (Pipecat resends its config) and Cartesia's `generation_config.speed` (sent with
  every message), both live. Pitch is never touched. Fast, short turns add "keep it brief" to the prompt; slow,
  long ones "be more measured". Text mode has no speech to time, so nothing changes. The baselines (`BASELINE_PACE`:
  en 12, te 14, hi 12 characters a second) and the other constants are untuned guesses.
- **Backchannels** (`CallerTurns`, `Clips`), voice calls with `speech.backchannel.enabled`: at a pause in a
  turn with `min_speech_secs` of speech and some transcript, while the agent is silent and `cooldown_secs`
  after the last, a short non-committal sound in the call's language (`BACKCHANNELS`: Mm-hmm, హ్మ్, जी...),
  never the same twice running, plays if 0.2 s later the turn is still open and the caller hasn't gone on.
  None once Smart Turn has judged the caller done, while the transcript is still coming: Scribe's path asks
  for a commit then (`CommitTranscriptFrame`), Sonex's says so (`SmartTurnDone`, `TurnDoneFrame`). Clips are
  made once per voice, language and phrase over the provider's REST API (`voice/tts.py`, `synthesize`, with
  the live voice's settings: Sarvam's `target_language_code`, pitch on bulbul:v4-flash) in the background at
  the start of the call and on a language switch, and kept in `services/voice/.cache/backchannels`, written
  whole (a temporary file, then renamed). Audio under 40 ms, or a Sarvam WAV not 8 kHz 16-bit mono, counts as
  a failed clip and isn't kept; a clip not ready is skipped. A clip goes straight to the transport's output
  as plain audio, 40 ms at a time, and stops as soon as the caller speaks again, the turn closes, the agent
  speaks or the call is interrupted: Pipecat only counts TTS audio as the bot speaking, so it doesn't touch
  the caller's turn; it isn't text, so it's neither said nor in the context. It's reported as a `backchannel`
  event.

Not verified live: how any of it sounds; the vendors' REST requests for clips (the Sarvam request matches
Pipecat's own and the dashboard preview's; Cartesia's follows its docs of 2026-11-15, Bearer auth and version
2026-08-14, where Pipecat 1.15's live service sends `X-API-Key` and 2026-03-01); whether the browser's echo
cancellation keeps a clip out of the caller's transcript; the pace baselines.

## How a call flow runs (`voice/flow.py`)

Each step of the spec's flow becomes a Flows node when the call reaches it:

| Step | What happens |
|---|---|
| call start | passes straight on |
| greeting, error handling with a line | the line is said word for word, then the next step (after a greeting, the caller speaks first) |
| handoff, call ending | the line (or a default in the agent's language) is said, then the call ends; phone transfer comes with telephony |
| collection, identification | `save_details(<fields>)`; the values are kept and shown to the LLM so it doesn't ask twice |
| tool, API request | `run_<tool>(<the tool's input>)` through the dashboard; success → next, failure → retries (`max_retries`), then fallback |
| intent, condition, decision | one function per branch, described by its condition |
| any step | its fallback and escalation connections are functions too; `max_retries` caps how often it's entered |

## Files

| File | What it is |
|---|---|
| `voice/bot.py` | Entry point: one call per browser connection |
| `voice/flow.py` | The spec's call flow as Pipecat Flows nodes |
| `voice/context.py`, `voice/prompts.py` | What the LLM sees, per step |
| `voice/spec.py` | Agent spec v2 in pydantic (mirrors `packages/agent-config/spec.ts`) |
| `voice/runtime_api.py` | Session tokens and the dashboard's runtime API |
| `voice/pipeline.py` | The pipeline, speech-to-text and LLM setup |
| `voice/sonex.py` | Sonex Labs streaming speech-to-text (our Pipecat service): holds audio until the stream is ready, reopens a stream Sonex closes |
| `voice/tts.py`, `voice/voices.py` | TTS vendors (one adapter each) and each Sarvam voice's model |
| `voice/talk_page.py`, `voice/web/` | What `/client` shows: a note that calls start from the dashboard |
| `voice/metrics.py` | Per-turn latency, sent to the Test page |
| `voice/speech.py` | Speech delivery: spoken text only, pronunciations, caller pace, backchannels |
| `voice/scenarios.py` | Scenario tests: `POST /scenarios/run` plays one test scenario as a text call with a simulated caller and simulated tools |
| `voice/health.py` | `GET /health`: with a version's session token, whether this runtime can take calls on it (shared secret, the dashboard reachable, the vendor keys its calls need); without one, just "up" |
| `voice/recorder.py` | Debug: `RECORD_STT_AUDIO=1` saves the audio reaching speech-to-text |

## Adding a TTS vendor

Vendors differ in what their API lets us control (speed range, pitch, sample rate). Each one is an adapter in
`voice/tts.py`:

1. Write a builder `(voice, language) -> TTSService` that maps the spec's voice settings onto the vendor's API.
2. Add a `Provider(speed_range=..., build=..., synthesize=..., speed=...)` entry to `PROVIDERS`: `synthesize`
   makes backchannel clips (16-bit PCM at `SAMPLE_RATE`) over the vendor's REST API, and `speed` is the settings
   delta that changes a live service's speed (check the Pipecat service applies it mid-call).
3. Add `"<vendor>"` to the voice provider in `packages/agent-config/spec.ts` and `voice/spec.py`, and its settings
   to `apps/web/src/lib/voice-settings.ts` so the dashboard offers only what it supports.
