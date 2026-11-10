# Implementation Plan: prototype

Status: **DRAFT, awaiting approval**. Spec: [SPEC-prototype.md](../SPEC-prototype.md). Tasks: [todo.md](todo.md).
Parked: the tenancy-auth plan is in [parked/](parked/).

## Overview
Build the voice side first, because it's where the unknowns are (Sarvam + Pipecat compatibility, the context builder, barge-in). Then the dashboard grows around it in vertical slices: agents → voices → knowledge → setup AI → test call → call log. The evals come last, once there's a real agent to evaluate, and they drive the prompt tuning.

## Architecture Decisions
- **The agent config JSON Schema is the single source of truth** (`packages/agent-config/agent-config.schema.json`). The zod and pydantic models are checked against shared fixtures in both test suites, so the two sides can't drift apart.
- **The context builder is a pure function** `build_context(config, history, budget) -> messages`. It doesn't depend on Pipecat, so it's unit-testable, and the evals use it as is.
- **The voice service is stateless between calls.** At call start it fetches `GET /api/agents/:id/config` from the dashboard; at call end it POSTs the transcript, outcome, summary and metrics to `/api/calls`.
- **The post-call summary and outcome** are generated in the voice service (it holds the transcript), using `gemma4` with JSON output, and validated against the outcome schema before posting.
- **Ports:** dashboard on :3000, voice service on :7860, both bound to localhost.
- **Demo business:** the eval and fixture cases use a **made-up restaurant and a made-up clinic** until the founder names a real one. They're easy to swap.

## Task List
### Phase 1: Voice core (riskiest first)
- [ ] P1: Voice service skeleton and integration check
- [ ] P2: Agent config contract (schema, zod, pydantic)
- [ ] P3: Context builder
- [ ] P4: Pipeline from config, with barge-in
- [ ] P5: Latency metrics collector

### Checkpoint A: talk to a hand-written config through the Pipecat test page; all pytest green

### Phase 2: Dashboard foundation
- [ ] P6: Scaffold `apps/web` with the design system and shell
- [ ] P7: Agents: list, single-page form, config API
- [ ] P8: Voices: Bulbul speakers and Cartesia voices
- [ ] P9: Knowledge: PDF upload and extraction

### Checkpoint B: create and edit a full agent in the dashboard; voice service loads its config

### Phase 3: The demo flow
- [ ] P10: Setup AI chat → agent config
- [ ] P11: Test-call page in the dashboard
- [ ] P12: Call records and call log

### Checkpoint C: the whole six-step flow works end to end

### Phase 4: Quality
- [ ] P13: Eval runner and agent-reply cases
- [ ] P14: Setup AI evals and prompt tuning to targets
- [ ] P15: Playwright smoke test, axe and responsive pass

### Checkpoint D: all 7 success criteria met; `/review`

## Risks and Mitigations
| Risk | Impact | Mitigation |
|---|---|---|
| The Sarvam key isn't whitelisted for `gemma4` | High (blocks P1) | Check it in P1 first. Meanwhile, use another Sarvam chat model through the same config field. |
| Pipecat's OpenAI-compatible LLM service doesn't fit Sarvam's `/v2/chat/completions` (streaming or tool calls) | High | P1 tests it. Fallback: a small custom Pipecat LLM service around the Sarvam SDK (one file). |
| Pipecat's API changes between versions (legacy Sarvam STT) | Med | Pin exact versions in P1; check the docs before each voice task. |
| Gemma 4 misses eval targets in Telugu | Med | Tune prompts first (P14). If it still misses, switching the model is a config change; the founder decides. |
| Using the same model as judge inflates scores | Low | Rule checks carry the 100% categories; the founder spot-checks the judge's reasons; swap the judge model if needed. |
| OneDrive syncing `node_modules` / `.venv` | Med | Exclude those folders from sync, or move the repo outside OneDrive. |

## Open Questions
- Demo business: a real one (with their OK) or the made-up ones? This doesn't block anything before P13.
