# Implementation plan: voice agent platform

Status: **in progress** (started 2026-11-10). Spec: [SPEC-platform.md](../SPEC-platform.md). Tasks: [todo.md](todo.md).
History: the prototype plan and tasks (P1–P8 done) and the parked tenancy-auth plan are in [archive/](archive/).

## What already exists and is kept

| Built | Becomes |
|---|---|
| Voice runtime (`services/voice`): Pipecat pipeline, ElevenLabs/Soniox STT, Sarvam `gemma4`, Bulbul/Cartesia TTS adapters, barge-in, context builder with speaking style and AI-disclosure rule, `set_language`, latency observer, `/client` talk page | The runtime plane. Phase 7 makes it run spec v2 through Pipecat Flows and accept session tokens. |
| `@voice/agent-config` (zod + pydantic + shared fixtures) | Grows `AgentSpec` v2; v1 is deleted once the runtime runs v2. |
| `@voice/voice-catalog` (Sarvam voices) and the Cartesia voice client | Voice configuration (Phase 7). |
| Dashboard shell, design tokens, shadcn components, form patterns | The app shell; the landing page reuses the tokens. |
| SQLite, the single-page agent form, the config API, the Voices page | **Removed in Phase 2.** SQLite no longer loads on Node 26, and the brief replaces the form with the AI builder. |

## Phase order

The brief's ten phases, with one change: **the runtime learns spec v2 before the testing phase**, because browser tests must run the real workflow. The phone channel stays with approval and deployment.

1. **Architecture and contracts:** this plan, the spec, and agent spec v2 with workflow validation.
2. **Foundation:** Postgres with RLS, Google sign-in, the landing page and the dashboard shell. → *Checkpoint A*
3. **Agents and lifecycle:** versions, statuses, the agent list and agent pages.
4. **AI builder:** Claude Haiku requirement discovery and generation of the draft spec. → *Checkpoint B*
5. **Knowledge:** upload, extraction, OCR, retrieval, facts with provenance.
6. **Flow editor and versions.** → *Checkpoint C*
7. **Voice, tools and runtime v2:** voice and language configuration, integrations and tools, and the runtime running spec v2.
8. **Testing environment:** browser and text tests, live diagnostics, scenario tests. → *Checkpoint D*
9. **Approval, deployment and telephony.**
10. **Monitoring and hardening.** → *Checkpoint E*

## Architecture decisions

These are recorded in the spec's Decisions table:
- Next.js full-stack control plane.
- Postgres + pgvector in Docker Compose.
- Approved dependency list.
- Pipecat Flows for execution.

Implementation choices that follow from them:
- **Tenancy:** `organization_id` plus RLS on every tenant table. `withOrg()` sets the scope per transaction, and the app's database role can't bypass RLS. A personal organization is created at first sign-in.
- **Versions are immutable once approved**, enforced by a database trigger, not just app code.
- **Background jobs** are rows claimed with `FOR UPDATE SKIP LOCKED`, so no queue broker is needed.
- **Runtime ↔ control plane:** HMAC service token both ways. Browser test sessions get a 5-minute signed token.
- **Tool calls run in the control plane**, so credentials never reach the runtime or a prompt.
- **Files** are stored on local disk under `DATA_DIR` behind `put/get/delete`; S3-compatible storage comes at deployment (Phase 10).

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Google OAuth and Anthropic credentials aren't set up yet | Blocks testing sign-in (2.2) and the builder (4.x) live | Build against the real APIs; tests use Better Auth test sessions and recorded model replies; the UI says which variable is missing. |
| Claude Haiku's flow designs are poor or invalid | High | Schema-validated output, one repair pass, `validateWorkflow`, builder evals before Checkpoint B. |
| Pipecat Flows doesn't fit every node type | Medium | Phase 7 compiles node types one at a time with tests; unsupported types are refused at validation, never silently skipped. |
| Telugu OCR and embedding quality | Medium | Choose in Phase 5 with a small Telugu/English sample set; the founder judges the results. |
| Extra network hop for tools and knowledge (runtime → control plane) | Latency | Measure in Phase 8; cache per call; move hot paths only if the numbers say so. |
| A different Node on npm's PATH: npm scripts use any `node_modules/.bin/node` in a parent folder. A Node 27 alpha there made Next 16.4.6 crash on every request (vercel/next.js#101216) | High | Node 24 LTS (`engines`); the dashboard README shows how to check which Node npm scripts run. |
| OneDrive syncing `node_modules`, `.venv` and Docker volumes | Medium | Postgres data lives in a Docker volume, not the repo; exclude heavy folders from sync or move the repo out of OneDrive. |

## Open questions (none block Phase 1–3)

1. **Phase 2.2:** create a Google OAuth client. Redirect URI: `http://localhost:3000/api/auth/callback/google`. Put its ID and secret in `.env`.
2. **Phase 4:** an `ANTHROPIC_API_KEY` with API billing. A Claude Pro subscription doesn't include API credits.
3. **Phase 5:** which parser, OCR and embedding providers to use. This decides where documents are sent; I'll ask with options.
4. **Phase 9:** which telephony provider (Exotel or Plivo).
