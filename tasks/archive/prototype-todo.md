# Tasks: prototype

Plan: [plan.md](plan.md). Tasks are done in order. A task is done only when its Verify steps pass. Vendor audio and latency are judged by the founder, not by these tasks.

## Phase 1: Voice core

- [x] **P1: Voice service skeleton and integration check**
  - Acceptance: `services/voice` set up with `uv`, with exact pinned versions of Pipecat (with Sarvam, Cartesia and SmallWebRTC) and ruff/pytest; `.env.example` lists `SARVAM_API_KEY` and `CARTESIA_API_KEY`; a minimal bot (Saaras v3 → gemma4 → Bulbul v3, and a Cartesia option) runs behind Pipecat's prebuilt SmallWebRTC page; a one-off script confirms gemma4 streaming and tool calls through the chosen Pipecat LLM service.
  - Verify: `uv run pytest` (one smoke test), `uv run ruff check .`; the founder talks to the bot on the prebuilt page.
  - Files: `services/voice/pyproject.toml`, `voice/server.py`, `voice/bot.py`, `scripts/check_llm.py`, `.env.example`. Size: M
  - Needs: keys in `.env`.
  - Status (2026-11-09): code done, with pipecat-ai pinned at 1.15.0 via uv.lock; pytest (2) and ruff pass. Pipecat 1.15 ships `SarvamLLMService` with native `gemma4` support, so no custom LLM service is needed. `scripts/check_llm.py`: gemma4 streaming PASS, tool calls PASS. The bot server runs and serves `/client`. Founder live-tested and signed off. Since then STT is ElevenLabs Scribe v2 realtime (Soniox fallback), Cartesia TTS generates at 8 kHz, and a `set_language` tool switches STT, LLM and TTS between Telugu and Hindi mid-call.

- [x] **P2: Agent config contract**
  - Acceptance: `agent-config.schema.json` (version 1) holds the fields in the spec; zod (TS) and pydantic (Python) models; shared valid and invalid fixtures pass and fail identically in both languages.
  - Verify: `uv run pytest tests/test_config.py`; `npm test` in `packages/agent-config`.
  - Files: `packages/agent-config/{agent-config.schema.json,index.ts,fixtures/*.json,config.test.ts}`, `services/voice/voice/config.py`, `tests/test_config.py`. Size: M
  - Status (2026-11-09): done. zod is the authoring side; the JSON Schema file is generated from it and a test fails if they drift (`UPDATE_SCHEMA=1 npm test` regenerates). Added `agent_type` (from flow step 1) and defined `FlowStep` as `{name, instruction}`. 2 valid + 11 invalid shared fixtures pass identically in vitest and pytest.

- [x] **P3: Context builder**
  - Acceptance: `build_context(config, history, budget)` returns messages in the fixed order (guardrails → AI-disclosure rule → agent prompt → knowledge → flow); trimming never drops the system prompt or the latest user turn; an interrupted assistant turn keeps only the spoken text.
  - Verify: `uv run pytest tests/test_context.py`.
  - Files: `voice/context.py`, `voice/prompts.py`, `tests/test_context.py`. Size: S
  - Status (2026-11-09): done; 9 tests. Budget is in characters (shortcut until a tokenizer is needed). Interrupted turns carry `spoken`; trimmed history always starts at a user turn so tool results never lose their call. Spot-check with real gemma4 on the restaurant fixture: 12/12 replies as expected (flow, AI disclosure, no invented price, knowledge, injection, Hindi switch). Not yet wired into the bot: that's P4.
  - Speaking style (2026-11-10): a "How you talk" section (`SPEAKING_STYLE` in `voice/prompts.py`) makes replies sound like a person on the phone: everyday spoken Telugu/Hindi instead of translated, written phrasing, no re-greeting, no "how can I help you?" tails, small talk answered, one apology for complaints, "are you an AI?" answered and then back to the call. Checked on 16 scenarios × 2 runs against real gemma4 with the demo config. Before, gemma4 said things like "మీకు స్వాగతం" for "you're welcome" and "మీకు కలిగిన ఇబ్బందికి క్షమించండి". After, it says "సారీ అండి, ఆ డీటెయిల్స్ నా దగ్గర లేవు, కనుక్కుని చెప్తాను". Some formal words still slip through (మరియు, క్షమించండి) now and then; P13/P14 evals tune further. The temperature stays at the API default: 0.7 added no naturalness and brought formal words back. The demo greeting is now "నమస్కారం అండి, Spice Garden నుంచి ప్రియ మాట్లాడుతున్నాను. చెప్పండి?", since the model copies the greeting's style.

- [x] **P4: Pipeline from config, with barge-in**
  - Acceptance: `build_pipeline(config)` picks the TTS by `voice.provider` and plugs in the context builder; user speech during agent speech cancels the in-flight LLM and TTS; replies tagged with an old request id are dropped.
  - Verify: `uv run pytest tests/test_pipeline.py` (fake STT, LLM and TTS).
  - Files: `voice/pipeline.py`, `voice/bot.py`, `tests/fakes.py`, `tests/test_pipeline.py`. Size: M
  - Status (2026-11-09): done. `build_pipeline(config, transport)` picks STT/TTS from the config and runs `build_context` before every LLM call. Barge-in and stale-reply dropping are Pipecat's own interruption handling (old TTS context ids are discarded); `test_pipeline.py` proves it with fakes built on the real service bases, and a mutation check confirmed the test fails without the barge-in. The bot loads `AGENT_CONFIG` (default `services/voice/agents/demo.json`) and speaks the config's greeting directly. 31 tests green.
  - STT fix (2026-11-09): Pipecat's ElevenLabs service committed at every 0.2 s VAD pause, so Scribe transcribed short clips without context (A/B on the raw API: 52% vs 0% CER on fluent Telugu; invented phrases). Now `TurnCommitElevenLabsSTT` commits once per user turn, with VAD + smart-turn (`UserTurnProcessor`) before the STT. In the real pipeline: fluent 22.8% → 12.4% CER, hesitant speech unchanged (~18%) because smart-turn itself ends the turn at mid-sentence pauses. Open: smart-turn may end Telugu turns too early; check in the live test.
  - Superseded (2026-11-10): no local VAD or smart-turn now. `VendorTurnElevenLabsSTT` lets Scribe end each utterance after `TURN_SILENCE_SECS` (default 1.0) of silence: 0.8% CER over real WebRTC on synthetic Telugu.

- [x] **P5: Latency metrics collector**
  - Acceptance: per turn: STT final, LLM first token, TTS first byte, first audio out (ms since end of user speech); sent to the browser over the data channel and kept for the call record.
  - Verify: `uv run pytest tests/test_metrics.py` (given timestamps → expected figures).
  - Files: `voice/metrics.py`, `tests/test_metrics.py`. Size: S
  - Status (2026-11-10): done; 5 tests, and a mutation check confirmed they catch a stale speech end and a turn that doesn't restart. `LatencyObserver` (a Pipecat observer, off the audio path) times each turn from the last speech a local Silero VAD heard. That VAD only times turns and never decides them. Pipecat's own `UserBotLatencyObserver` needs VAD frames in the pipeline, which we no longer have. Each turn goes to the browser as an RTVI server message (`{"latency": {...}}`) and is kept in `LatencyObserver.turns` for P12. The talk page shows the latest turn, e.g. "Last reply 2.17 s after you stopped · STT 1.50 · LLM 0.30 · TTS 0.38 · playback 0.00" (headless Chrome, a recorded caller turn). STT includes the 1.0 s turn silence. "Playback" is when the server starts sending audio; network and browser buffering come after it.

### Checkpoint A
- [x] All pytest and ruff green; the founder talks to a hand-written Telugu config on the /client talk page; review. (Signed off 2026-11-10.)

## Phase 2: Dashboard foundation

- [x] **P6: Scaffold `apps/web` with the design system and shell**
  - Acceptance: Next.js (TS strict), Tailwind 4 semantic tokens (light and dark), shadcn/ui themed from the tokens, sidebar (Agents, Voices, Calls) and content layout, SQLite + Drizzle with a first migration, and an empty state on each section.
  - Verify: `npm run typecheck && npm run lint && npm test && npm run build`; check by eye at 320 / 1440 px in both themes.
  - Files: `apps/web/*` (scaffold), `src/app/globals.css`, `src/app/layout.tsx`, `src/components/app-sidebar.tsx`, `src/db/*`. Size: M
  - Status (2026-11-10): done.
    - **Workspace:** npm workspaces at the repo root (`apps/*`, `packages/*`) with one lockfile; the web app imports `@voice/agent-config`.
    - **Stack:** Next.js 16.4 (App Router, Cache Components and Turbopack, as `create-next-app` defaults) with Tailwind 4. shadcn/ui uses its default preset (Base UI primitives, compact "nova" style), themed from the spec's tokens in `globals.css`. Light and dark follow the OS.
    - **Shell:** sidebar (Agents, Voices, Calls) with an empty state per section.
    - **Database:** SQLite + Drizzle. The first migration creates `agents`, whose `config` JSON is typed by `@voice/agent-config`. `npm run dev` migrates first.
    - **Checks run:** typecheck, lint (shadcn's `use-mobile` hook rewritten with `useSyncExternalStore` to pass React's lint rules), test (migrations applied to an in-memory DB, fixture round-trip), Prettier and build.
    - **Headless Chrome:** at 320 / 768 / 1024 / 1440 px in both themes, no horizontal overflow; axe (WCAG 2.1 A/AA + best practice) finds no violations; tab order and visible focus checked; the mobile sidebar closes after navigating.
    - **Bug found by the check:** `buttonVariants()` on a `<Link>` dropped the outline border, so `ButtonLink` now merges the classes.
    - **Node 20.17 limits:** better-sqlite3 is pinned to 12.9.0 (newer releases ship no Node 20 Windows binaries and would need Visual Studio to build), with Vitest 4, ESLint 9 and TypeScript 5.9. The shadcn CLI wants 20.18.1+ but runs.

- [x] **P7: Agents: list, single-page form, config API**
  - Acceptance: agent list (empty, loading and error states); a single page with sections for basics, prompt, guardrails, flow and outcome schema; saving validates with zod; `GET /api/agents/:id/config` returns a valid config.
  - Verify: `npm test` (API validation tests); manual create and edit.
  - Files: `src/db/schema/agents.ts`, `src/app/agents/page.tsx`, `src/app/agents/[id]/page.tsx`, `src/app/agents/agent-form.tsx`, `src/app/api/agents/[id]/config/route.ts`. Size: M
  - Status (2026-11-10): done.
    - **Pages:** the list streams in behind a skeleton, with empty and error (retry) states. New and edit share one page with five sections. Guardrails are one per line; flow steps can be added, reordered and removed; the outcome schema is JSON.
    - **Saving:** the `saveAgent` server action validates against `@voice/agent-config` (the same zod contract the voice service uses). Field errors show inline, focus moves to the first one, and each error clears once that field is edited. Create redirects to the agent's page; save refreshes its title.
    - **Reads:** every read calls `connection()` (better-sqlite3 is synchronous; see the README).
    - **Config API:** `GET /api/agents/:id/config` re-validates on the way out, with 404 for an unknown id and 500 for a stored config that no longer passes.
    - **Voice service:** with `AGENT_ID` set, it loads that agent from the dashboard (`DASHBOARD_URL`).
    - **Checks run:** 19 vitest (validation, storage order, config API 200/404/500, save action, form draft round-trip) and 54 pytest (including a dashboard fetch against a local HTTP server).
    - **Headless Chrome:** empty submit, then bad JSON, then create, rename and save, then the config API, the list and a 404. axe is clean on all pages in both themes, with no overflow at 390 px.
    - **Live check:** the voice service loaded a browser-created agent by id.

- [x] **P8: Voices: Bulbul speakers and Cartesia voices**
  - Interim (2026-11-10): the voice service's talk page (`services/voice/voice/web/`, http://localhost:7860/client, in place of Pipecat's prebuilt console) has a voice dropdown (all 261 Sarvam voices) and a 0.5-2.0x speed slider, chosen before Connect and passed to the bot per call. Vendor differences live in `voice/tts.py` (one adapter per vendor).
  - Acceptance: the Voices page lists Bulbul v3 speakers for the chosen language plus the Cartesia account's voices (or a pasted id); the agent form has a voice picker; a config pointing at an unknown voice is rejected.
  - Verify: `npm test` (voice-library tests with a mocked Cartesia list); manual pick.
  - Files: `src/server/voice-library/{sarvam.ts,cartesia.ts}`, `src/db/schema/voices.ts`, `src/app/voices/page.tsx`, `src/app/agents/voice-picker.tsx`. Size: M
  - Status (2026-11-10): done.
    - **Shared catalogue:** the Sarvam speaker list moved to `packages/voice-catalog/sarvam.json`, read by both the dashboard and the voice service (`voice/voices.py`). Labels are identical on both sides, and a test checks it.
    - **Voices page:**
      - *Your Cartesia voices:* the library, stored by reference in a `voices` table (provider + id + name), plus add by pasted id.
      - *From your Cartesia account:* the organization's own voices, listed live (`GET /voices?is_owner=true`, `Cartesia-Version: 2026-08-14`, paginated).
      - *Sarvam voices:* filtered by language, the language's personas then the 37 v3 speakers.
    - **Agent form:** one voice picker grouped as Cartesia, then the agent's language, then any-language voices, re-ordered when the language changes.
    - **Saving:** `saveAgent` refuses a voice that's neither a Sarvam id nor in the library. A removed voice shows as "(not in the voice library)" instead of silently switching.
    - **Root `.env`:** Next.js only reads `apps/web/.env*`, so `src/env.ts` reads the repo-root `.env` (real env vars win) for `CARTESIA_API_KEY` and `DATABASE_FILE`. Migrations and app read the same file.
    - **Checks run:** 28 vitest (catalogue, language ordering, Cartesia client with mocked pages and a rejected key, library, add/remove actions, unknown-voice save) and 54 pytest after the move.
    - **Headless Chrome:** the language filter, adding by id with errors then success, listing the account's 2 real voices, picking a Cartesia voice when creating an agent, removing it, then saving is refused. axe is clean in both themes, with no overflow at 390 px.

- [ ] **P9: Knowledge: PDF upload and extraction**
  - Acceptance: upload one or more PDFs to an agent; the text is extracted and stored; the size limit and unreadable-file errors are shown inline; the extracted text can be previewed.
  - Verify: `npm test` (extraction on sample PDFs); manual upload.
  - Files: `src/server/knowledge/extract.ts`, `src/db/schema/documents.ts`, `src/app/api/agents/[id]/documents/route.ts`, `src/app/agents/knowledge-section.tsx`, `tests/fixtures/*.pdf`. Size: M

### Checkpoint B
- [ ] Create a full agent in the dashboard; the voice service loads it by id and you can talk to it on the /client talk page; review.

## Phase 3: The demo flow

- [ ] **P10: Setup AI chat → agent config**
  - Acceptance: a chat panel on the agent page asks about the goal, then generates greeting, prompt, flow, guardrails and outcome schema from the type, the answers and the PDF text; bad JSON is repaired or rejected with a retry; the generated fields fill the form for editing.
  - Verify: `npm test` (prompt contents; parser on recorded replies); manual run.
  - Files: `src/server/agent-builder/{prompt.ts,generate.ts,parse.ts}`, `src/app/agents/setup-chat.tsx`, `tests/agent-builder.test.ts`. Size: M

- [ ] **P11: Test-call page in the dashboard**
  - Acceptance: a "Talk" page connects with `PipecatClient` + SmallWebRTC to the voice service for this agent; shows the mic level, the agent's speaking state, the live transcript (`aria-live`) and per-turn latency chips; can be ended; mic-denied and service-down errors have their own states.
  - Verify: `npm run typecheck && npm run build`; manual call.
  - Files: `src/app/agents/[id]/talk/page.tsx`, `src/app/agents/[id]/talk/{call-panel.tsx,transcript.tsx,latency-chips.tsx}`. Size: M

- [ ] **P12: Call records and call log**
  - Acceptance: at call end the voice service generates the summary and outcome (validated against the outcome schema) and POSTs them to `/api/calls`; the Calls page lists calls; the detail view shows transcript, outcome, summary and latency.
  - Verify: `uv run pytest tests/test_call_record.py`; `npm test` (calls API validation); manual call → log.
  - Files: `voice/call_record.py`, `src/db/schema/calls.ts`, `src/app/api/calls/route.ts`, `src/app/calls/page.tsx`, `src/app/calls/[id]/page.tsx`. Size: M

### Checkpoint C
- [ ] The whole six-step flow works end to end in Telugu; review with the founder.

## Phase 4: Quality

- [ ] **P13: Eval runner and agent-reply cases**
  - Acceptance: `uv run python -m evals` loads the YAML cases (restaurant and clinic × te / hi / en), builds prompts through `build_context`, calls the real gemma4, runs the rule checks and the judge rubric, writes `evals/results/<date>.json` and prints pass rates by category and language; at least 8 cases per category.
  - Verify: the runner's own unit tests for the rule checks (`uv run pytest tests/test_eval_rules.py`); one full run.
  - Files: `evals/__main__.py`, `evals/rules.py`, `evals/judge.py`, `evals/cases/*.yaml`, `tests/test_eval_rules.py`. Size: M

- [ ] **P14: Setup AI evals and prompt tuning to targets**
  - Acceptance: setup-AI cases (3 types × 2 businesses × 3 languages); prompts tuned until every category meets its target; each change is recorded in the results history.
  - Verify: an eval run that meets all targets (results file committed).
  - Files: `evals/cases/setup_*.yaml`, `voice/prompts.py`, `apps/web/src/server/agent-builder/prompt.ts`. Size: M

- [ ] **P15: Playwright smoke test, axe and responsive pass**
  - Acceptance: one Playwright test runs create agent → setup AI (mocked) → open the talk page; axe shows no violations on every page; layouts hold at 320 / 768 / 1024 / 1440 px.
  - Verify: `npm run test:e2e`.
  - Files: `playwright.config.ts`, `e2e/prototype.spec.ts`. Size: S

### Checkpoint D
- [ ] All 7 success criteria in SPEC-prototype.md are met; run `/review` and the security pass; the founder signs off on the demo.
