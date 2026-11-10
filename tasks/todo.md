# Tasks: voice agent platform

Plan: [plan.md](plan.md). Spec: [SPEC-platform.md](../SPEC-platform.md). Tasks run in order. A task is done only when its Verify steps pass. The founder judges voice audio and vendor latency.

## Phase 1: Architecture and contracts

- [x] **1.1 Spec, plan and tasks**
  - SPEC-platform.md, this plan and this list. The prototype documents are archived.
- [ ] **1.2 Agent spec v2 and workflow validation**
  - Acceptance:
    - `AgentSpec` (zod) with every section of the spec, including all 18 node types.
    - Generated `agent-spec.schema.json`.
    - `validateWorkflow(spec)` covers every rule in the spec and reports each problem against its node or edge.
    - Valid and invalid fixtures.
    - v1 stays until the runtime moves (7.3).
  - Verify: `npm test -w @voice/agent-config`: one test per validation rule, plus the fixtures and a schema-drift check.
  - Files: `packages/agent-config/{spec.ts,workflow.ts,spec.test.ts,agent-spec.schema.json,fixtures/spec/*}`. Size: M

## Phase 2: Foundation (Postgres, auth, landing, dashboard)

- [ ] **2.1 Postgres and tenancy foundation**
  - Acceptance:
    - `docker-compose.yml` runs Postgres + pgvector.
    - Drizzle uses `pg`, and tests run on PGlite.
    - `withOrg()` sets the RLS scope.
    - A non-bypass app role.
    - SQLite, the v1 agent form, the config API and the Voices page are removed. The voice catalogue and the Cartesia client stay.
    - The Node 20 pins are lifted (Node 26).
  - Verify: `npm test` with an RLS test (no scope → zero rows, other organization → zero rows); `npm run typecheck && npm run lint && npm run build`.
  - Size: M
- [ ] **2.2 Google sign-in and sessions**
  - Acceptance:
    - Better Auth with Google: HTTP-only secure cookies, session expiry, sign-out.
    - `proxy` guards the app routes.
    - A personal organization is created on first sign-in.
    - `requireOrg()` is used by every server action.
    - Account settings: sign out, delete account.
    - A missing Google key shows a clear message.
  - Verify:
    - Integration tests on PGlite: first sign-in creates the user, organization and owner membership; a second sign-in reuses them.
    - Isolation test: organization A sees nothing of B's.
    - Manual Google sign-in once keys exist.
  - Size: M
- [ ] **2.3 Landing page**
  - Acceptance: hero, product, how it works, capabilities, languages, voice samples (real recorded samples or none), example workflows, security, call to action, footer. Light and dark. Reduced motion respected. The call to action goes to sign-in.
  - Verify: axe clean; no overflow at 320 / 768 / 1024 / 1440 px.
  - Size: M
- [ ] **2.4 Dashboard shell and overview**
  - Acceptance:
    - Sidebar: Overview, My Voice Agents, Create Agent, Knowledge Base, Call History, Analytics, Integrations, Settings, Billing (disabled, "coming later").
    - Overview shows real counts from the database (zeros when empty) and recent activity from the audit log.
  - Verify: tests for the overview query scoped to the organization; axe and responsive checks.
  - Size: S

### Checkpoint A
- [ ] Sign in with Google and land on your own empty dashboard. A second Google account sees none of the first account's data. Review with the founder.

## Phase 3: Agents and lifecycle

- [ ] **3.1 Agents, versions, audit log, lifecycle**
  - Acceptance: tables with RLS; a trigger makes approved versions immutable; `transition(agent, event)` allows only the spec's transitions; every lifecycle change is audited.
  - Verify: a test per allowed and refused transition; a trigger test.
  - Size: M
- [ ] **3.2 My Voice Agents and the agent page**
  - Acceptance:
    - Cards show name, type, description, voice, languages, status, calls, last active and created date.
    - Actions: open, edit, test, activate/deactivate, call history, duplicate, delete (archive, with confirmation).
    - The agent page shows versions and status.
    - The activation toggle runs the real checks and fails honestly while no runtime deployment exists.
  - Verify: action tests; Playwright: create → duplicate → archive.
  - Size: M
- [ ] **3.3 Create Agent entry**
  - Acceptance: creates a `DRAFT` agent with an empty draft version and opens the builder.
  - Size: S

## Phase 4: AI builder (Claude Haiku)

- [ ] **4.1 Builder AI client and requirements model**
  - Acceptance:
    - Provider interface with an Anthropic implementation; the model comes from `BUILDER_MODEL`, checked against current docs.
    - A `Requirements` schema covering the brief's discovery list.
    - Extraction with structured output.
    - Follow-up questions only for what's missing.
  - Verify: tests on recorded replies; prompts never include credentials.
  - Size: M
- [ ] **4.2 Discovery chat**
  - Acceptance: agent-type suggestions, a free-text description, a streaming chat, and a live requirements panel the user can correct. Persisted in `builder_sessions`.
  - Verify: action tests; Playwright with a mocked model.
  - Size: M
- [ ] **4.3 Draft generation**
  - Acceptance: requirements (+ facts) → a complete `AgentSpec` that passes zod and `validateWorkflow`, with one repair pass, saved as the draft version. Status moves `DRAFT → CONFIGURING → READY_FOR_REVIEW` as appropriate.
  - Verify: tests on recorded replies (valid, repairable, unrepairable); a hand-run eval on 6 businesses × 3 languages.
  - Size: M

### Checkpoint B
- [ ] Describe two different businesses; get valid, business-specific drafts. Review with the founder.

## Phase 5: Knowledge

- [ ] **5.0 Choose parsers, OCR and embeddings** (ask the founder: this decides where documents go)
- [ ] **5.1 Upload and Knowledge Base page**
  - Acceptance: PDF, PNG/JPG, TXT, DOCX, CSV, XLSX; type sniffed from the bytes; size limit; sha256 dedupe; stored under `DATA_DIR`; status and errors inline.
  - Size: M
- [ ] **5.2 Knowledge worker**
  - Acceptance: Python job claimer; text extraction with OCR fallback for scanned pages; cleaning; chunking; embeddings into pgvector; a retrieval endpoint scoped to the organization.
  - Size: L
- [ ] **5.3 Facts with provenance**
  - Acceptance: products, prices, policies, FAQs, hours, contacts and delivery rules, each with its source quote. Conflicts are flagged for the user to resolve. Facts feed the builder (4.3).
  - Size: M

## Phase 6: Flow editor and versions

- [ ] **6.1 Canvas**
  - Acceptance: React Flow with ELK auto-layout and a custom component per node type, rendered from the draft spec.
  - Size: M
- [ ] **6.2 Editing**
  - Acceptance: a node panel with every field in the spec; add, delete, connect and disconnect; branches, fallbacks and escalation paths; problems from `validateWorkflow` shown on the nodes; zustand store; saves the draft version.
  - Size: L
- [ ] **6.3 Versions**
  - Acceptance: version list, a summary of changes between versions, rollback to an approved version as a new draft.
  - Size: M

### Checkpoint C
- [ ] Generate a flow, edit it on the canvas, save, reload: identical. Review.

## Phase 7: Voice, tools and runtime v2

- [ ] **7.1 Voice and language configuration**
  - Acceptance: only real provider voices; gender and accent filters where the catalogue has them; speed, plus pitch and expressiveness only where the provider supports them; server-side preview; language policy fields.
  - Size: M
- [ ] **7.2 Integrations and tools**
  - Acceptance: REST/webhook tools; credentials encrypted with `CREDENTIALS_KEY`; tool test run; server-side execution with authorization; audit.
  - Size: L
- [ ] **7.3 Runtime runs spec v2**
  - Acceptance: pydantic `AgentSpec`; compiled to Pipecat Flows nodes; context builder per node; runtime API client (version, knowledge, tools, events); session-token check; v1 removed.
  - Size: L

## Phase 8: Testing environment

- [ ] **8.1 Test console**
  - Acceptance: text simulation and browser mic on the same version; live transcript, current node, tool calls, knowledge hits, state, latency and errors.
  - Size: L
- [ ] **8.2 Scenario tests**
  - Acceptance: scenarios generated from the spec (normal, unexpected, missing info, interruptions, tool failure, escalation…); run in text mode and judged; critical failures block review.
  - Size: M

### Checkpoint D
- [ ] Test a generated agent by voice and text in the browser. Review.

## Phase 9: Approval, deployment and telephony

- [ ] **9.1 Review and approval**
  - Acceptance: a review screen of every section; approve → validate all → freeze (hash, approver, time) → provision → health → `OFFLINE`; edit returns to the builder.
  - Size: M
- [ ] **9.2 Activation and deployments**
  - Acceptance: runtime `/deployments` and `/health`; activate → `ONLINE` only after health passes; deactivate drains; `DEGRADED`/`FAILED` with reasons.
  - Size: M
- [ ] **9.3 Telephony adapter** (ask: Exotel or Plivo)
  - Acceptance: a phone transport feeds the same orchestration; a phone deployment uses the same version and voice.
  - Size: L

## Phase 10: Monitoring and hardening

- [ ] **10.1 Call history and call detail** (transcript, tool calls, summary, latency, version). Size: M
- [ ] **10.2 Analytics** (the brief's metric list, scoped to the organization). Size: M
- [ ] **10.3 Hardening:** OpenTelemetry tracing, rate limits, retention settings, data export, security review, load and recovery tests, deployment setup (S3-compatible storage, reverse proxy, monitoring). Size: L

### Checkpoint E
- [ ] The brief's section 24 works end to end. Review with the founder.
