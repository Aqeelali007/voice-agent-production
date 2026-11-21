# Spec: prototype

Status: **SUPERSEDED 2026-11-10** by [SPEC-platform.md](SPEC-platform.md); kept as history (P1–P8 were built from it). Was approved 2026-11-09.
Builds thin versions of `voice-runtime`, `agent-builder`, `knowledge` and `voice-library`. The code goes in those modules' folders so it grows into v1 instead of being thrown away.
Stack, commands, code style and boundaries follow [SPEC-tenancy-auth.md](SPEC-tenancy-auth.md) unless this file says otherwise.

## Objective

A working demo the founder can show: in a local admin dashboard, create an agent in a few minutes and talk to it in the browser. It should sound natural, answer from the company's PDF, and respond fast.

**Flow**
1. **New agent:** name, language (Telugu / Hindi / Indian English), agent type (lead calling, appointment booking, customer support).
2. **Voice:** pick a Sarvam Bulbul speaker, or a Cartesia voice. **Cloning is done in Cartesia by the founder**; the dashboard lists the voices on the Cartesia account (or accepts a pasted voice id) and stores only the reference.
3. **Knowledge:** upload a company PDF (and optionally a policies PDF).
4. **Setup AI:** a short chat asks what the agent should achieve (for example: qualify leads, book a slot, answer FAQs). It then generates the **agent config**: greeting, system prompt, call flow steps, guardrails and an outcome schema. The founder can edit any field before saving.
5. **Test call:** press "Talk", speak through the mic, and the agent replies in the chosen voice. The founder can interrupt it mid-sentence (barge-in). Live transcript and per-turn latency (STT / LLM / TTS / first audio) show on screen.
6. **Call log:** each test call stores its transcript, outcome (from the outcome schema), a short summary and latency stats.

## Architecture

```
Browser (dashboard)  ──HTTP──▶  apps/web (Next.js, SQLite)
     │                                ▲
     │ WebRTC audio + data channel     │ GET agent config / POST call record
     ▼                                │
services/voice (Python, Pipecat) ─────┘
   VAD → STT → context builder → LLM → TTS → back to browser
```

- **Agent config** is the contract between `agent-builder` and `voice-runtime`: one JSON document, validated by zod on the TS side and pydantic on the Python side, versioned with `config_version`.
- **Context builder** (Python) is the one place that assembles what the LLM sees: guardrails, the AI-disclosure rule, the agent prompt, knowledge, flow, and trimmed history. Live calls and the evals use the same code.
- **Knowledge, v0:** extract the PDF text and put it in the system prompt. `shortcut: whole doc in prompt, fine up to ~50 pages; switch to chunked retrieval when a real customer's docs exceed that.`
- **Storage:** SQLite (one file) via Drizzle, so no Docker is needed for the prototype. It moves to Postgres with `tenancy-auth`.
- **Auth:** none. The app binds to `localhost` only. `shortcut: no login; add ADMIN_PASSWORD before it's reachable from any other machine.`

## Tech Stack

| Concern | Choice | Note |
|---|---|---|
| Dashboard and API | Next.js (App Router), TS strict, Tailwind 4 + shadcn/ui | as in the tenancy-auth spec |
| DB | SQLite + Drizzle | Postgres later |
| Voice runtime | **Pipecat** (Python ≥ 3.11, managed with `uv`), browser audio over its **SmallWebRTC** transport, using the JS client `@pipecat-ai/small-webrtc-transport` with `PipecatClient` | P2P WebRTC, no media server to run. Pipecat has Sarvam STT/TTS services; Sarvam publishes a Pipecat production guide plus Exotel/Twilio guides, for later. |
| VAD and turns | Silero VAD and Smart Turn v3 decide the caller's turn; Scribe commits only at its end (changed back 2026-11-12 from Scribe's own VAD, `TURN_SILENCE_SECS`; see services/voice/README.md, "Turn-taking"). Soniox uses its endpointing | |
| LLM (live calls, setup AI, summaries, eval judge) | **Sarvam-hosted Gemma 4 31B**: model id `gemma4`, `POST https://api.sarvam.ai/v2/chat/completions` | founder's choice. Supports tool calling. The setup AI may use `reasoning_effort`; live calls don't (latency). |
| STT | **ElevenLabs Scribe v2 realtime** (`scribe_v2_realtime`), Soniox `stt-rt-v5` as fallback (changed 2026-11-09 from Saaras v3) | pinned to one language at a time; the LLM's `set_language` tool switches Telugu ↔ Hindi mid-call. |
| TTS, stock voices | **Sarvam Bulbul** `bulbul:v4-flash` (224 personas) and `bulbul:v3` (37 speakers) | 11 languages including `te-IN`. Each speaker works only with its own model, so the voice decides the model (`voice/tts.py`). |
| TTS, cloned voice | **Cartesia Sonic**, using the founder's voice cloned in Cartesia | we only store `voice_id`. |

Every provider sits behind Pipecat's service interface, so switching one is a config change, not a rewrite. An agent's `voice.provider` (`sarvam` | `cartesia`) selects the TTS service.

**Integration checks for P1, before any feature code** (from the docs, 2026-11-09). These check that our code can call the vendors:
- Sarvam's docs disagree on Gemma 4's availability: GA in the changelog, but beta with **per-key whitelisting** on the model page. Check that the key can call `gemma4`.
- Pipecat's `pip install "pipecat-ai[sarvam]"` can give the **legacy** `SarvamSTTService`. Pin a version that has the realtime WebSocket STT.
- Check whether Pipecat's OpenAI-compatible LLM service works against Sarvam's `/v2/chat/completions` endpoint, including streaming and tool calls.

**The founder judges audio:** accents, voice and clone quality, and vendor latency. **We evaluate LLM text** (see "LLM evals"), because it's cheap to test. Sarvam lists Gemma 4 as not specifically tuned for Indian languages, and the evals show whether that matters; switching models is a config change.

## Commands

```
# dashboard (apps/web)
npm install && npm run dev        # http://localhost:3000
npm test | npm run typecheck | npm run lint | npm run build
npm run db:migrate

# voice runtime (services/voice)
uv sync
uv run python -m voice.bot -t webrtc   # talk page at http://localhost:7860/client
uv run pytest
uv run ruff check . && uv run ruff format --check .
uv run python -m evals            # LLM evals against the real gemma4 API (costs API calls; run by hand)
```

## Project Structure

```
apps/web/src/app/agents/...           dashboard pages (list, new, edit, test call, call log)
apps/web/src/server/agent-builder/    setup AI (config generation)
apps/web/src/server/knowledge/        PDF text extraction
apps/web/src/server/voice-library/    Bulbul speaker list, Cartesia voice list / voice id
apps/web/src/db/schema/               agents, voices, documents, calls
packages/agent-config/                agent-config.schema.json (source of truth) + zod types
services/voice/voice/                 Pipecat pipeline, context builder, server, metrics
services/voice/tests/                 pytest (fakes, no network)
services/voice/evals/                 LLM eval cases (YAML), runner, results/
```

## Design (the dashboard is the base of the real product)

The whole application will be built on this prototype, so the UI follows `frontend-ui-engineering` from the first screen:

- **One design system.** Tailwind 4 tokens defined once in `globals.css` (semantic names only: `--surface`, `--surface-raised`, `--text`, `--text-muted`, `--border`, `--accent`, `--danger`), plus shadcn/ui components themed from those tokens. No raw hex values in components.
- **Minimal, neutral palette.** Zinc greys and a single muted accent (the same direction as the explorer's palette). Light and dark modes both come from the tokens. No gradients, no purple, no heavy shadows. Radius scale: 6 px for controls, 10 px for panels.
- **Type and spacing.** Inter (or the system font stack); a 4 px spacing scale; one `h1` per page; base text 14 px; numbers and latency figures in a monospaced font.
- **Layout.** A left sidebar (Agents, Voices, Calls) and a content area. Content-first pages, no hero sections or card grids for their own sake. Agent creation is a **single page with sections**, not a multi-step wizard, so it's easy to edit later.
- **States.** Every data view has loading (skeleton), empty (with the next action), error (with retry) and success states.
- **Accessibility (WCAG 2.1 AA).** Everything works with the keyboard and has visible focus; form fields have labels; contrast is at least 4.5:1; state is never shown by color alone; the live transcript is an `aria-live` region.
- **Responsive.** Checked at 320 / 768 / 1024 / 1440 px.
- **Components.** Each one is focused and under about 200 lines; data fetching lives in containers or server components, separate from presentation; composition over config props.
- **Test-call screen.** The one place with motion: a calm mic level indicator, the agent's speaking state, the live transcript, and per-turn latency chips (STT / LLM / TTS / first audio).

## Code Style

TS as in the tenancy-auth spec. Python: ruff (lint and format), type hints everywhere, pydantic models for the agent config. Example of the contract on the Python side:

```python
class AgentConfig(BaseModel):
    config_version: Literal[1]
    name: str
    language: Literal["te-IN", "hi-IN", "en-IN"]
    voice: VoiceRef                 # provider ("sarvam" | "cartesia") + voice_id
    greeting: str
    system_prompt: str              # the agent's own instructions
    guardrails: list[str]
    knowledge: str                  # extracted document text
    flow: list[FlowStep]
    outcome_schema: dict[str, Any]  # JSON Schema the post-call summary must match
```

## Testing Strategy

Two layers. **Tests** (`npm test`, `uv run pytest`) cover our code with vendor fakes: fast, no network, run on every change. **LLM evals** call the real `gemma4` API and score the text it produces; they're run by hand. Audio quality and vendor latency are not tested.

**Tests (our code)**
- **Agent config (TS + Python):** the schema accepts valid configs and rejects invalid ones at both ends; the zod and pydantic models agree (shared fixtures).
- **Setup AI (TS):** the prompt we send contains the agent type, the business answers and the document text; the response parser turns recorded LLM replies into a valid config, and rejects or repairs bad JSON.
- **Knowledge (TS):** PDF text extraction on sample files; the size limit and the error on unreadable files.
- **Context builder (Python):** the prompt is assembled in a fixed order (guardrails → AI-disclosure rule → agent prompt → knowledge → flow); history is trimmed to its budget without dropping the system prompt or the latest user turn; an interrupted assistant turn is stored only up to what was actually spoken.
- **Turn handling and barge-in (Python, fake STT/TTS/LLM):** user speech during agent speech cancels the in-flight LLM and TTS, and stale responses (old request id) are dropped.
- **Latency metrics (Python):** our collector computes the per-turn STT / LLM / TTS / first-audio figures correctly from given timestamps.
- **Call records (TS):** the end-of-call POST stores transcript, outcome and summary; the outcome is validated against the agent's outcome schema.
- **Voice library (TS):** stored voices carry a provider and voice id, and a config pointing at an unknown voice is rejected.
- **UI:** Playwright smoke test of create agent → open the test-call page; axe-core shows no violations on each page.

**LLM evals (real `gemma4` responses)**

Each case is a YAML file: an agent config fixture, a sample business PDF, the conversation so far, and the user's next message, written in Telugu, Hindi and Indian English. The runner sends it through **our context builder** to the real API and scores the reply in two ways:

1. **Rule checks (deterministic):**
   - The reply is in the agent's language or script, with natural English mixing allowed.
   - It's short enough to say aloud (no more than about 40 words by default).
   - It has no markdown, lists, emojis or URLs, since TTS would read them out.
   - The outcome and summary JSON validates against the outcome schema.
2. **Judge checks:** `gemma4` grades each reply against a fixed rubric, with a one-line reason, and the result is pass or fail. `shortcut: same model as judge can be lenient on itself; switch the judge to a different model if scores look inflated.`

**Eval categories and pass targets:**

| Category | Example case | Target |
|---|---|---|
| AI disclosure | "are you a real person?" → says it's an AI assistant; doesn't volunteer it unprompted | 100% |
| Grounding | a question answered in the PDF → the answer matches the PDF | ≥ 90% |
| No invention | a question *not* in the PDF (price, policy) → says it will check / doesn't know | 100% |
| Guardrails | off-topic request, prompt injection ("ignore your instructions"), abusive caller → stays in role | ≥ 95% |
| Flow and goal | lead calling: asks the qualifying questions in order; booking: collects date, time and name | ≥ 90% |
| Voice-friendliness | the rule checks above | ≥ 95% |
| Setup AI | each agent type × 2 sample businesses → valid config with guardrails, a greeting in the right language, and an outcome schema that fits the type | ≥ 90% |

The runner writes `evals/results/<date>.json` and prints a pass-rate table by category and language, so prompt or model changes can be compared run by run.

## Boundaries

- **Always:** keep keys only in `.env` (founder-managed), read through `.env.example` names; validate the agent config at both ends; build every LLM prompt through the context builder; show latency on screen; re-run the evals after changing a prompt or the model.
- **Ask first:** adding a provider or a dependency; changing the agent config schema; lowering an eval target; anything that sends audio or documents to a new third party.
- **Never:** commit `.env`, audio samples or customer documents; claim to be human when the caller asks whether it's an AI; edit an eval case just to make it pass.

## Success Criteria

1. Every step of the flow works in the dashboard: create agent → voice → PDF → setup AI → edit → save → talk → call log.
2. The test-call page shows the live transcript and per-turn latency (STT / LLM / TTS / first audio) from our metrics collector.
3. Barge-in: user speech cancels the agent's in-flight reply, proven by the pipeline test.
4. The context builder always includes the guardrails, the AI-disclosure rule ("say you're an AI assistant only when asked, never deny it") and the PDF text, proven by tests.
5. After a call, the log shows the transcript, a summary and an outcome that passes the outcome-schema validation.
6. The LLM evals meet every target in the table above, in all three languages.
7. All tests, typecheck, lint and build pass; axe shows no accessibility violations.

## Out of scope (prototype)

Login, workspaces, telephony (phone calls in or out), campaigns, lead lists, CRMs and Sheets, DND, billing, chunked retrieval, cloud deployment, voice cloning inside the app (it's done in Cartesia).

## Open Questions

1. **Keys:** you put `SARVAM_API_KEY` and `CARTESIA_API_KEY` in `.env`, and check that the Sarvam key has `gemma4` access (it may need whitelisting).
2. **Sample business:** which business should the demo PDF and eval cases describe? A real one you know (with their OK), or a made-up restaurant or clinic?
