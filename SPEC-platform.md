# Spec: voice agent platform

Status: **APPROVED 2026-11-10** (founder's brief of 2026-11-10; decisions below). Replaces [SPEC-prototype.md](SPEC-prototype.md) and [SPEC-tenancy-auth.md](SPEC-tenancy-auth.md), which stay as history.
Plan: [tasks/plan.md](tasks/plan.md). Tasks: [tasks/todo.md](tasks/todo.md).

## Objective

A multi-tenant SaaS where a business or individual signs in with Google, describes the voice agent they want, and the **application AI** (Claude Haiku) designs it: requirements, a visual call flow, voice, languages, knowledge and tools. The user edits the flow visually, tests the agent in the browser, approves it, and then activates it for calls. The dashboard shows each agent's status, calls and performance.

**The user's path:** home page → Google sign-in → dashboard → Create agent → AI requirement chat → generated call flow → visual editing → optional documents → voice and languages → test → review → explicit approval → agent created (offline) → activate → monitor.

Not a chatbot, not a prompt form. **The workflow graph is the source of truth**: the runtime prompt and node behaviour are derived from it, never written separately.

## Architecture

```
                 ┌──────────────────── CONTROL PLANE: apps/web (Next.js, TypeScript) ────────────────────┐
Browser ──HTTPS──▶ landing · Google sign-in (Better Auth) · dashboard · AI builder · flow editor · review     │
                 │ server actions + route handlers · zod at every boundary · org scope from the session    │
                 │ Postgres (+pgvector, RLS per organization) · file storage · Anthropic API (builder)     │
                 └───────▲───────────────────────────────┬───────────────────────────────────────────────┘
       runtime API (HMAC │ service token)                │ deploy / drain / health (HMAC service token)
                         │                               ▼
                 ┌──────────────────── RUNTIME PLANE: services/voice (Python, Pipecat) ──────────────────┐
Browser ─WebRTC──▶ transports: browser (SmallWebRTC) · phone (telephony adapter, later)                      │
 (session token) │ VAD/turns → streaming STT → flow orchestrator (Pipecat Flows) → context builder → LLM    │
                 │ → tools / knowledge (via control plane) → streaming TTS → playback · latency observer   │
                 └──────────────────────────────────────────────────────────────────────────────────────────┘
                 services/knowledge-worker (Python): extraction, OCR, chunking, embeddings (Phase 5)
```

- **Two planes, two languages, no more.** The control plane owns users, organizations, agents, versions, documents, tools, credentials and analytics. The runtime plane owns live sessions only and is stateless between calls.
- **Agent spec** (`@voice/agent-config`, `spec_version: 2`) is the contract between the planes: zod on the TS side, pydantic on the Python side, generated JSON Schema, shared fixtures. One approved, immutable version runs on every channel, so the browser test and the phone line use the same voice and flow.
- **Runtime → control plane:** the runtime fetches an approved version's spec, searches knowledge, executes tools and reports call events through `/api/runtime/*`, authenticated with the call's HMAC-signed session token, which also scopes every request to the call's workspace and agent version. **Tool credentials never leave the control plane**; the runtime asks it to execute a tool.
- **Browser test sessions:** the dashboard checks that the user owns the agent, then issues a signed, 5-minute session token (organization, agent, version). The runtime accepts only valid tokens.
- **No extra services until needed:** no Redis until live call state must be shared across runtime processes (telephony), no queue broker (jobs use Postgres `FOR UPDATE SKIP LOCKED`), no microservices beyond the two planes plus the knowledge worker.

## Decisions (2026-11-10)

| Question | Decision | Why |
|---|---|---|
| Control-plane backend | **Next.js full-stack** (founder chose over FastAPI) | Keeps the built shell; Better Auth gives Google OAuth, HTTP-only sessions, CSRF checks and organizations, so auth isn't hand-assembled. |
| Node | **Node 24 LTS** | Supported by every part of the stack until April 2028. (A crash first blamed on Node 26 came from a Node 27 alpha that npm scripts found on their PATH; see apps/web/README.) |
| Database | **Postgres + pgvector in Docker Compose** | Data stays local in development; the same image runs in production. RLS isolates organizations; pgvector avoids a separate vector DB. |
| Dependencies | Approved: `better-auth`, `pg`, `@electric-sql/pglite` (tests), `@anthropic-ai/sdk`, `@xyflow/react`, `elkjs`, `zustand`, Pipecat Flows (built into Pipecat 1.15 as `pipecat.flows`; the separate `pipecat-ai-flows` package was removed), `@pipecat-ai/client-js` and `@pipecat-ai/small-webrtc-transport` (the test console, 2026-11-11) | Each is added in its phase after checking current docs. Parsers, OCR and embeddings are decided in Phase 5, since they decide where documents go. |
| Knowledge processing (2026-11-11) | Text is extracted locally (pypdf, python-docx, openpyxl, CSV/TXT) in a Python worker. **OCR of scanned PDFs and images: Claude vision**. **Embeddings: OpenAI** (hosted). Facts are pulled out by Claude Haiku. | Founder's choices. Scanned pages and document text go to Anthropic; text chunks go to OpenAI. Nothing else leaves the server. |
| No paid AI keys yet (2026-11-11) | Until an `ANTHROPIC_API_KEY` is added, **Sarvam** (the key the runtime already uses) does the builder and facts (`glm5.3`, reasoning `low`) and OCR of images (`gemma4`), with strict JSON Schema output. Claude takes over automatically once its key is set. **Embeddings run locally in Ollama** (`nomic-embed-text`, 768 dimensions), replacing OpenAI. Scanned PDFs are refused with a clear message (rendering pages needs Pillow). Uploaded documents are English only. | The founder can't add paid Anthropic or OpenAI keys for now. Document text and images go to Sarvam; search vectors never leave the server. Callers speak Telugu and Hindi, so the runtime searches in English (Phase 7). |
| Runtime flow execution | **Pipecat Flows**: each workflow node becomes a flow node with its own instructions and functions | The graph really runs, and the test screen can show the current node. To verify against current docs in Phase 7. |
| Not adopted from the brief | TanStack Query, Framer Motion, Redis now, separate vector DB, Nginx/Prometheus/Grafana now | Server components + actions cover data fetching; CSS covers the landing animations; the rest arrives with deployment (Phase 10) or telephony. |

## Agent spec v2 (the contract)

```ts
AgentSpec {
  spec_version: 2
  agent: { name, type, description, purpose }        // type: customer_support | sales | receptionist | personal_assistant
                                                      //   | appointment_booking | lead_generation | technical_support
                                                      //   | order_management | real_estate | custom
  personality: { tone, style, formality: casual | neutral | formal }
  languages: { primary, secondary[], auto_detect, allow_switching, keep_english_terms }   // te-IN | hi-IN | en-IN
  voice: { provider: sarvam | cartesia, voice_id, speed, pitch?, expressiveness? }   // pitch: Sarvam v4-flash voices; expressiveness: Sarvam v3 voices
  call_limit?: { max_seconds: 60..7200, warn_seconds: 0..600 (< max) }   // absent: no limit
  handoff?: { enabled, team?, destination? (needed when enabled), hours: { days: mon..sun[], opens, closes }[],
              timezone (IANA, exactly as listed: TIME_ZONES), max_wait_secs: 10..600, fallback: callback | message | end, callback_allowed }
  objectives: string[]
  workflow: { nodes: Node[], edges: Edge[] }
  knowledge_sources: { document_id }[]
  tools: { id, name, description, input_schema, integration_id | null }[]   // a tool calls its integration: input as query parameters (GET) or JSON (POST)
  guardrails: string[]
  escalation_rules: { when, action: transfer | callback | ticket, target? }[]
  post_call_actions: { type: summary | webhook | tool, description, tool? }[]
  outcome_schema: JSON Schema
  test_scenarios: { name, caller, expect }[]
}
Node { id, type, name, purpose?, instructions?, say?, expects?, fields?: {name, description, type, required}[],
       tool?, timeout_secs?, max_retries?, position? }
Edge { id, source, target, kind: next | branch | fallback | escalation, condition? }
```

Node types: call_start, greeting, customer_identification, user_input, intent_classification, information_collection, condition, decision_branch, knowledge_retrieval, tool_execution, api_request, llm_response, human_handoff, confirmation, error_handling, retry, call_ending, post_call_action.

`validateWorkflow(spec)` returns every problem with its node or edge, and blocks approval:
- exactly one call start (no incoming, one outgoing); at least one ending; ids unique; edges point at real nodes; no self-loops;
- every node reachable from the start, and every node can reach an ending (call ending or human handoff);
- decision, condition and intent nodes have at least two `branch` edges, each with a distinct condition; `branch` edges only leave those nodes; other nodes have at most one `next` edge;
- tool and API nodes name a tool that the spec declares; collection and identification nodes define uniquely named fields; a greeting says something;
- post-call actions only follow an ending.

**Two views of one workflow.** The detailed flow editor edits `workflow` node by node. The simple view (`/agents/[id]/flow/simple`, `src/lib/flow/phases.ts`) shows the same `workflow` grouped into a few phases by node type (greeting, understanding the need, collecting information, answering, taking action, error handling, hand-off, close). The phases are a projection with nowhere in the spec to store them, so their titles are fixed: renaming and reordering apply to the steps inside them. A step's failure path is its `fallback` edge, else its `escalation` edge (as the runtime takes it). An edit that would remove or bypass steps says which ones and asks first; one that would add a flow problem is refused.

**Call limit and handoff** (both optional; old specs are unchanged). `call_limit` is enforced by the runtime's own per-call timer (`voice/ending.py`), never the browser; it starts when the caller connects and counts from the call's recorded start, so a reconnect on the same session gets only the time left: at `max_seconds - warn_seconds` the agent warns the caller through the normal LLM and voice, at `max_seconds` it says a fixed goodbye and the call ends by code; the call's outcome is `time_limit`. How a call ends is decided once (`CallFlow.end`), whichever of the limit, a hang-up or the flow's ending comes first. `handoff` is the settings every transfer runs with: the `transfer_to_person` function (offered only while handoff is enabled and in `hours`), a `human_handoff` step and an `escalation_rules` entry with `transfer` all go through it. Disabled, absent or out of hours, the agent never offers a person, a `human_handoff` step offers the `fallback` instead, the escalation exit (fallback edge, else escalation) skips the escalation, and a call back is promised only when `callback_allowed`. A transfer is confirmed to the caller only after the transfer seam (`voice/handoff.py`, `Transfer`) reports success; with no telephony provider it always reports failure. The summary handed over (who, why, collected, steps, tools, language) is built from the call's state and kept in the call's `handoff_requested` event.

**Deploying a spec change:** deploy the voice runtime before the dashboard. The runtime refuses specs with fields it doesn't know (`voice/spec.py` is strict), so a dashboard that saves new fields first breaks calls on those agents until the runtime catches up.

The AI disclosure rule, guardrails and speaking style are added by the runtime's context builder on every turn; a spec can't remove them. Document text is retrieved as data and never becomes instructions.

## Data model (Postgres)

Auth tables come from Better Auth (plural names): `users`, `sessions`, `accounts` (Google), `verifications`, `organizations`, `members`, `invitations`. On first sign-in a personal organization is created, so individuals and teams use the same model.

Every table below has `organization_id uuid not null`, a foreign key, an index and an RLS policy. Queries run inside `withOrg(orgId, tx => …)`, which sets `app.org_id` for that transaction; the app's database role can't bypass RLS.

| Table | Holds | Notes |
|---|---|---|
| `agents` | name, type, description, `status`, `draft_version_id`, `deployed_version_id`, timestamps | status is the lifecycle below |
| `agent_versions` | `number`, `spec` jsonb (validated AgentSpec), `spec_hash`, `state` (draft/approved), creator, approver, `approved_at` | **a trigger refuses any UPDATE or DELETE of an approved version** |
| `builder_sessions` | the requirement chat and the structured requirements so far | one per agent draft |
| `agent_deployments` | agent, version, channel (browser/phone), status, endpoint, last health result | |
| `documents` | file name, type, size, sha256, storage key, processing status and error | files live in storage, not the DB |
| `knowledge_chunks` | document, position, text, `embedding vector(768)`, source reference (page/section) | |
| `knowledge_facts` | kind (product, price, policy, faq, hours, contact, delivery), data jsonb, source document + chunk + quote, `verified`, `conflict_group` | provenance and conflicts |
| `integrations`, `integration_credentials` | one API endpoint each (name, GET/POST, URL, sign-in: none, bearer or a named header, last test result); its secret AES-256-GCM encrypted with `CREDENTIALS_KEY`, bound to the integration's id | credentials are never sent to the browser or a prompt; calls go only to public addresses, without following redirects |
| `calls` | agent, version, channel (browser/phone), mode (voice/text), the user for a test call (a masked caller for phone), times, status, language, outcome, saved details, summary, failure reason, and its events and per-turn latency | one row per call session; its events in order (what was said, steps, saved details, tool runs, knowledge searches, language, ending) are kept with it as jsonb, like a scenario run's (in 10.1, instead of a separate `call_events` table) |
| `audit_logs` | actor, action, target, data, time | approvals, activations, deletions, credential changes |
| `workspace_settings` | how long call records are kept (null: until deleted) | one row per workspace; owners and admins change it |
| `rate_limits` | hits per action and user in fixed windows | no workspace data, so no RLS; shared by every dashboard process |

**Kept in jsonb on purpose:** a version's workflow (nodes and edges have no life outside their version, and an approved version must be one hashable, immutable snapshot). **Computed, not stored:** analytics (from `calls` and their events on each view; moved into SQL or materialized when workspaces grow).

## Agent lifecycle

`DRAFT → CONFIGURING → READY_FOR_REVIEW → APPROVED → PROVISIONING → ONLINE ⇄ OFFLINE`, plus `DEPLOYMENT_PENDING`, `DEGRADED`, `FAILED`, `ARCHIVED`. Transitions live in one tested function; anything else is refused.

- **Approve** (user action, audited): validate spec, workflow, tools, knowledge, voice and runtime requirements → freeze the version (hash, approver, time) → provision → health check → `OFFLINE`. Approval never starts taking calls.
- **Activate:** re-validate → check credentials and integrations → runtime readiness → register the endpoint → health check → `ONLINE`. Any failure → `FAILED` with the reason shown.
- **Deactivate:** stop new sessions → let live calls finish → release resources → `OFFLINE`. Live calls are never cut.
- **Edits** create a new draft version; live and new calls keep the deployed version until a new one is approved and deployed. Rollback redeploys an earlier approved version; an earlier approved version can also be restored as the draft, to change or approve again.

## API contracts

**Control plane (session cookie; org scope always from the session, never from input):**
- `/api/auth/*`: Better Auth (Google sign-in, session, sign-out).
- Server actions for dashboard mutations (agents, versions, lifecycle, documents, tools, settings), each validated with zod.
- Builder turns and draft generation are server actions (`src/app/(app)/agents/[id]/builder/actions.ts`) that return whole replies; a streaming route can replace them if replies feel slow.
- `POST /api/agents/:id/documents`: multipart upload (type sniffed from bytes, size-limited).
- `POST /api/agents/:id/test-sessions`: returns `{ runtime_url, token }` for a browser test.

**Runtime → control plane (`Authorization: Bearer <HMAC service token>`):**
- `GET /api/runtime/session` (the session's spec and business facts), `POST /api/runtime/knowledge/search`, `POST /api/runtime/tools/:id/execute`; each takes the call's session token (`Authorization: Bearer`), an HMAC-signed `{workspace, user, agent, version, expiry}` the dashboard issues (`RUNTIME_SECRET`). Live call events (heard, said, step, collected, tool, knowledge, language, ended, latency) go straight from the runtime to the test console as RTVI server messages; call history: the runtime reports each call's start (`POST /api/runtime/call`) and its end with everything that happened (`PATCH`); the summary, when the agent's design has a summary step after the call, is written by the dashboard's AI provider.

**Control plane → runtime:** `GET /health` (with a version's session token: the runtime checks the token, fetches the spec and checks the vendor keys its calls need; approval asks before freezing and again once the agent is set up), `POST /deployments` (validate and warm a version), `DELETE /deployments/:id` (drain). Going online, health re-checks and switching versions use `GET /health` (Phase 9.2); `/deployments` and the drain arrive with the phone line (9.3), the first channel that calls a deployed agent. Browser sessions: `POST /sessions/browser` with the session token (WebRTC offer). Telephony webhooks arrive in Phase 9.

Errors cross every boundary as `{ error: { code, message } }`, never as stack traces.

## Tech stack

| Concern | Choice |
|---|---|
| Runtime | Node 24 LTS (root `engines`), Python 3.13 (uv) |
| Control plane | Next.js 16 (App Router), TS strict, Tailwind 4, shadcn/ui (Base UI), lucide |
| Auth | Better Auth: Google provider, organization plugin, Drizzle adapter |
| DB | Postgres + pgvector (Docker Compose), Drizzle ORM + drizzle-kit migrations, `pg` driver; PGlite in tests |
| Application AI | Claude (Anthropic API) when `ANTHROPIC_API_KEY` is set, otherwise Sarvam; model from `BUILDER_MODEL` (default Claude Haiku or `glm5.3`), behind a small provider interface; structured output validated with zod |
| Flow editor | `@xyflow/react`, `elkjs` auto-layout, `zustand` editor state |
| Voice runtime | Pipecat 1.15 + Pipecat Flows; STT Sonex Labs (since 2026-11-15, our own Pipecat service, `voice/sonex.py`), then ElevenLabs Scribe v2 (committed at the turn's end), then Soniox; with Sonex and Scribe, turns decided by Silero VAD and Smart Turn v3; LLM Sarvam `gemma4` (per-agent runtime LLM later); TTS Sarvam Bulbul / Cartesia, generated and sent at 8 kHz as a phone line carries it, so browser tests and phone calls sound the same (the caller's audio stays 16 kHz for speech-to-text) |
| Tests | Vitest (unit + integration on PGlite), Playwright (end to end), pytest (fakes), LLM evals by hand |

## Design

- **App (dashboard, builder):** the existing token system in `globals.css` (semantic names only, light and dark, 6/10 px radii, Inter, 14 px base). Calm, dense, no decoration. The builder gets the most room: chat, flow canvas and node panel side by side on wide screens, stacked on narrow ones.
- **Landing page:** the same tokens plus a subtle accent gradient and restrained CSS motion (respecting `prefers-reduced-motion`). Trust over effects.
- **Every view:** loading, empty (with the next action), error (with retry) and success states; confirmation before destructive actions; keyboard and visible focus; labels on every field; contrast ≥ 4.5:1; status never shown by colour alone; works at 320 / 768 / 1024 / 1440 px. axe stays clean.

## Commands

```
docker compose up -d                       # Postgres + pgvector on :5432
npm install                                # repo root
npm run dev -w @voice/web                  # http://localhost:3000 (migrates first)
npm test | npm run typecheck | npm run lint | npm run build    (in apps/web or with -w)
cd services/voice && uv run python -m voice.bot -t webrtc     # runtime on :7860
uv run pytest && uv run ruff check . && uv run ruff format --check .
```

## Environment (`.env` at the repo root; names in `.env.example`)

`DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ANTHROPIC_API_KEY` (optional), `SARVAM_API_KEY`, `BUILDER_MODEL`, `OLLAMA_URL`, `EMBEDDING_MODEL`, `RUNTIME_URL`, `RUNTIME_SECRET`, `DASHBOARD_URL` (runtime side), `CREDENTIALS_KEY`, `DATA_DIR`, plus the voice keys already there. Missing credentials make the feature say what's missing; nothing pretends to succeed.

## Testing

- **Contract:** valid/invalid spec fixtures pass and fail the same in zod and pydantic; `validateWorkflow` has a test per rule.
- **Tenancy:** an isolation test proves organization A gets zero rows of B's data through the API and under RLS; every server action resolves scope from the session.
- **Lifecycle:** every allowed and refused transition; approved versions can't be changed (trigger test); approval ≠ activation.
- **Builder:** recorded model replies → valid specs; invalid output is repaired once or rejected; prompts contain the requirements and never contain credentials.
- **Runtime:** existing pytest suite (barge-in, context builder, latency, TTS adapters) plus spec-v2 → Pipecat Flows compilation and session-token checks.
- **End to end (Playwright):** sign-in (test session), create agent with a mocked builder, edit the flow, approve, activate fails honestly without a runtime.
- **Scenario tests (in the product, real APIs):** the agent's test scenarios, each played as a typed call by the runtime (`POST /scenarios/run` on the runner, with a session token): the real flow and LLM, a simulated caller, and simulated tools so nothing real is booked or changed. The dashboard then judges each call against what the scenario expects: pass, fail, or critical (broke a rule, claimed to be human, stated a fact it wasn't given, ignored a safety issue or an escalation). Runs are stored per version with the spec's hash; review needs a current run without critical failures. Automated tests simulate every API.
- **Evals (by hand, real APIs):** builder output quality and agent replies, as in the prototype spec.

## Boundaries

- **Always:** keys only in `.env`; org scope from the server-side session; zod at every boundary; build every runtime prompt through the context builder; audit approvals, activations, deletions and credential changes.
- **Ask first:** a new provider or dependency beyond the approved list; changing the agent spec schema beyond this document; anything that sends audio or documents to a new third party; lowering an eval target.
- **Never:** commit `.env`, audio or customer documents; trust an organization or user id from the client; expose a secret to the browser or a prompt; execute code the application AI generated; mark an agent `ONLINE` before its health check passes; change an approved version; let browser and phone voices diverge; claim to be human when asked.

## Success criteria

The brief's section 24, end to end: a new user understands the landing page, signs in with Google, describes a business, uploads a document, gets a validated draft with a visual flow, edits a node, sets voice and languages, tests in the browser (transcript, current node, tool calls, latency), approves, sees the agent created offline, activates it after a passing health check, and sees its calls and analytics. Plus: all tests, typecheck, lint and build pass; isolation and lifecycle tests are green; axe is clean.

## Out of scope for now

Billing (the nav item exists, disabled), SSO/SAML, 2FA, outbound campaigns, native CRM connectors (REST and webhooks first), in-app voice cloning, multi-region deployment.
