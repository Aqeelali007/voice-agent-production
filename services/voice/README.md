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
   `tool`, `knowledge`, `language`, `language_error`, `ended` (voice/flow.py), and each turn's `latency`. The call starts when the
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
     the step the call is in: rules, AI disclosure, the agent's role (or its saved `prompt`, word for word),
     how to talk, the language policy, business facts, the step's task and what the caller has given so far.
     To fit 32,000 characters, older history goes first, then whole business facts from the end, then the
     latest turn is shortened. Nothing else is cut: if the rest is over the budget by itself, it's sent in
     full with a short latest turn (which always gets at least a sixteenth of the budget, 2,000 characters), and
     a warning with sizes only is logged. Sections are found by structure, so headings inside a saved `prompt`
     don't matter. A `prompt` comes with two extra rules: the platform rules, AI disclosure, how to talk, live
     handover status and current step win over it, and its business details count as facts.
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
6. **Latency** (`voice/metrics.py`): an observer times each turn from when the caller stopped speaking to the
   final transcript, the LLM's first token, the TTS's first audio and the reply playing. An additive trace
   records VAD/STT/turn-release, each LLM request's provider TTFT, function boundaries, TTS and playback
   without transcript text, tool payloads, results or credentials. Call analytics labels tool/function turns.
7. **Call history** (`RuntimeApi.report_call`): when the browser is ready, the bot reports the call's start
   (`POST /api/runtime/call`); when it ends, what happened (`PATCH`: status, language, outcome, saved details,
   events, each turn's latency). A report that can't be saved is logged and never breaks the call. Network
   errors, timeouts, 429 and 5xx are retried a few times (`REPORTS` in `voice/runtime_api.py`: the start gets 3
   tries of 3 s, the end 3 tries of 5 s); the dashboard saves a repeated report once. A phone call's end report
   also carries `connected_seconds`, how long the call was connected: the dashboard uses it to charge the call
   if the start report was lost. If neither report is saved, a warning says the call may not be charged.

## Phone calls (Vobiz)

Each workspace has its own Vobiz account; its credentials stay in the dashboard and never reach this runtime.
Inbound and outbound calls both arrive the same way:

1. The dashboard answers Vobiz with `<Stream bidirectional="true" keepCallAlive="true"
   contentType="audio/x-l16;rate=16000">wss://<runtime host>/vobiz/ws?token=<session token></Stream>`. The token
   is the usual signed session token (plus `channel: "phone"` and `call: "<calls.id>"`, which the runtime
   ignores); the dashboard builds the URL from its `RUNTIME_PUBLIC_URL`.
2. `/vobiz/ws` (`voice/bot.py`, `phone_call`) checks the token like a browser session's (a bad one: close 1008,
   the token never logged), fetches the spec, reads Vobiz's `start` event (close 1011 if there's none in 10 s or
   its audio format isn't one below) and runs the same `CallRun` as a browser call: flow, context builder,
   time limit, recorder, call record. No RTVI and no text mode. The call starts (`POST /api/runtime/call` with
   `channel: "phone"`) and the greeting plays as the stream opens.
3. Audio (`voice/vobiz.py`, `VobizFrameSerializer`):

   | Direction | Vobiz format | Pipeline |
   |---|---|---|
   | in | L16 16 kHz (the contract) | passed through as is |
   | in | L16 8 kHz, mu-law 8 kHz | brought to 16 kHz (soxr quick quality: no hold-back) |
   | out | `playAudio`, L16 at 8 kHz, raw mono, base64 | the TTS rate; one message per 40 ms transport chunk |

   Barge-in sends `clearAudio`; the end of the call sends `stop`, which hangs up. The caller hanging up closes
   the socket: the call ends with no outcome, as when a browser leaves. L16's byte order isn't in Vobiz's docs;
   little-endian is assumed.
4. Human transfer (`VobizTransfer`): `POST /api/runtime/telephony/transfer {destination, reason}`, then
   `GET` it every second until `answered` (success), `failed` (with its reason) or the handoff's `max_wait_secs`
   (an honest failure). After `answered` Vobiz bridges the caller to the person and closes the socket; the call
   ends with outcome `handoff` and no `stop` is sent, so the person keeps the caller.

Tests (`tests/test_vobiz.py`) drive the route with an in-memory Vobiz socket and a fake dashboard; no real
Vobiz call or paid API was used in building this.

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
backchannels off, 3 s, 8 s; pace matching on; no honorific or pronunciations) and fixed rules. All simulated.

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
  last three replies' first three words (start differently) and the clarification note (below).
- **How clearly the caller was heard** (`heard_words`, `clarity`; tests/test_clarify.py): the "heard"
  `CallReporter` after speech-to-text keeps each caller turn's words with the STT's confidence (Soniox tokens,
  Scribe logprobs; Sonex gives none), from the turn's first final transcript until the user aggregator ends
  the turn. The `ContextBuilder` notes unclear words for one reply and, after 3 turns in a row hardly heard,
  takes the step's way out.
- **Removed**: listening sounds (backchannels), caller pace matching (the voice's speed and the "brisk" or
  "measured" hint) and the barge-in note were taken out of the pipeline because they slowed the replies down.
  The spec's `backchannel` and `match_caller_pace` settings are still accepted, and ignored.

## How a call flow runs (`voice/flow.py`)

Each step of the spec's flow becomes a Flows node when the call reaches it:

| Step | What happens |
|---|---|
| call start | passes straight on |
| greeting, error handling with a line | the line is said word for word, then the next step (after a greeting, the caller speaks first) |
| handoff, call ending | the line (or a default in the agent's language) is said, then the call ends; only phone calls can transfer (below) |
| collection, identification | `save_details(<fields>)`; the values are kept and shown to the LLM so it doesn't ask twice |
| tool, API request | `run_<tool>(<the tool's input>)` through the dashboard; success → next, failure → retries (`max_retries`), then fallback |
| intent, condition, decision | one function per branch, described by its condition |
| any step | its fallback and escalation connections are functions too; `max_retries` caps how often it's entered |

## Files

| File | What it is |
|---|---|
| `voice/bot.py` | Entry point: one call per browser connection or Vobiz stream (`CallRun` is the shared call) |
| `voice/vobiz.py` | Vobiz phone calls: the media stream's serializer, and `VobizTransfer` |
| `voice/flow.py` | The spec's call flow as Pipecat Flows nodes |
| `voice/context.py`, `voice/prompts.py` | What the LLM sees, per step |
| `voice/spec.py` | Agent spec v2 in pydantic (mirrors `packages/agent-config/spec.ts`) |
| `voice/runtime_api.py` | Session tokens and the dashboard's runtime API |
| `voice/pipeline.py` | The pipeline, speech-to-text and LLM setup |
| `voice/sonex.py` | Sonex Labs streaming speech-to-text (our Pipecat service): holds audio until the stream is ready, reopens a stream Sonex closes |
| `voice/tts.py`, `voice/voices.py` | TTS vendors (one adapter each) and each Sarvam voice's model |
| `voice/talk_page.py`, `voice/web/` | What `/client` shows: a note that calls start from the dashboard |
| `voice/metrics.py` | Per-turn latency, sent to the Test page |
| `voice/speech.py` | Speech delivery: spoken text only, pronunciations, how clearly the caller was heard |
| `voice/health.py` | `GET /health`: with a version's session token, whether this runtime can take calls on it (shared secret, the dashboard reachable, the vendor keys its calls need); without one, just "up" |
| `voice/recorder.py` | Debug: `RECORD_STT_AUDIO=1` saves the audio reaching speech-to-text |

## Adding a TTS vendor

Vendors differ in what their API lets us control (speed range, pitch, sample rate). Each one is an adapter in
`voice/tts.py`:

1. Write a builder `(voice, language) -> TTSService` that maps the spec's voice settings onto the vendor's API.
2. Add a `Provider(speed_range=..., build=...)` entry to `PROVIDERS`.
3. Add `"<vendor>"` to the voice provider in `packages/agent-config/spec.ts` and `voice/spec.py`, and its settings
   to `apps/web/src/lib/voice-settings.ts` so the dashboard offers only what it supports.
