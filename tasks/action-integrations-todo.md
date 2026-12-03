# Action Integrations Release 1 Task Ledger

Planning status: `COMPLETE`. Implementation status: `PENDING`.

Rules:

- Do not edit `tasks/plan.md` or `tasks/todo.md`.
- No task may edit more than five files.
- Re-read git status/diff before touching any listed dirty path.
- Preserve Custom API semantics and existing approved-version behavior.
- TDD is mandatory: a focused failing test must precede behavior code.
- `MAI` means MAI Code 2, reasoning effort medium.

## Baseline

- [x] **B00 — Establish safe baseline**
  - Acceptance: read required instructions/spec; identify existing integration/runtime/approval/flow paths; inspect dirty worktree; run focused local tests.
  - Verification:
    - `npm test --workspace=@voice/web -- src/server/integrations/integrations.test.ts src/server/agents/approval.test.ts src/server/runtime/runtime.test.ts src/lib/flow/ops.test.ts src/lib/flow/phases.test.ts 'src/app/(app)/agents/[id]/(employee)/flow/page.test.tsx'` → 6 files, 71 tests passed.
    - `npm test --workspace=@voice/agent-config -- spec.test.ts` → 63 tests passed.
    - `cd services\voice; uv run pytest tests/test_runtime_api.py tests/test_flow.py -q` → 19 tests passed, 2 warnings.
  - Files: read-only; no files changed.

## Phase 1: contracts and persistence

- [x] **T01 — Define the trusted provider/action catalog**  
  **Scope M (3 files), MAI A.** Create server-owned catalog types and Release 1 registrations only: Custom API, Calendar availability/create, Sheets append/update, Zoho lead create/update. Each action declares input/output schemas, required provider scopes, normalized result, risk, confirmation policy, idempotency mode, implementation state, and official-doc source. A not-registered implementation must never render as usable.  
  **Acceptance:**
  - [ ] Catalog is exhaustive for approved Release 1 and rejects unknown provider/action IDs.
  - [ ] Reads and writes are truthfully classified; unsupported Calendar cancel/reschedule and all out-of-scope capabilities are absent.
  - [ ] Tests fail for fabricated/unregistered actions and expose no secret fields.
  **Verification:** `npm test --workspace=@voice/web -- src/server/integrations/catalog.test.ts`; `npm run typecheck --workspace=@voice/web`.  
  **Dependencies:** B00.  
  **Likely files:** `apps/web/src/server/integrations/catalog.ts`; `apps/web/src/server/integrations/catalog.test.ts`; `apps/web/src/server/integrations/types.ts`.
  **Status (2026-12-01):** implemented and independently reviewed. The catalog suite has 12 passing tests. Web typecheck reaches only an unrelated existing error in `apps/web/src/server/telephony/lost-start.test.ts:206`; no T01 diagnostic remains.

- [x] **T02 — Extend the mirrored AgentSpec tool contract additively**  
  **Scope M (5 files), MAI B.** Add optional native-action metadata/policy to `Tool` while retaining `integration_id` and old Custom API shapes. Mirror strict parsing in Python and regenerate the schema. Do not add defaults to stored specs.  
  **Acceptance:**
  - [ ] Every existing valid fixture still parses byte-shape identically.
  - [ ] Native tools can carry catalog action ID, connection requirement, trigger guidance, confirmation mode, and idempotency mode.
  - [ ] Unknown fields/actions remain rejected at the relevant boundary.
  **Verification:** `npm test --workspace=@voice/agent-config -- spec.test.ts`; `npm run typecheck --workspace=@voice/agent-config`; `cd services\voice; uv run pytest tests/test_spec.py -q`.  
  **Dependencies:** T01.  
  **Likely files:** `packages/agent-config/spec.ts`; `packages/agent-config/spec.test.ts`; `packages/agent-config/agent-spec.schema.json`; `services/voice/voice/spec.py`; `services/voice/tests/test_spec.py`.
  **Status (2026-12-01):** implemented and independently reviewed. AgentConfig has 77 passing tests and typecheck passes; Python spec has 63 passing tests. Optional metadata is nullable only in Python runtime typing, while strict input permits omission and rejects explicit `null`; generated schema has no nullable or default-null variants.

- [x] **T03 — Add RLS-scoped connection, grant, and execution persistence**  
  **Scope M (5 files), MAI C.** Add additive metadata for provider connections, encrypted credential kind/status, per-version action grants/revocations, and execution history/idempotency. Preserve all existing `integrations` and `integration_credentials` rows/behavior. Use a unique `(organization_id, idempotency_key)` constraint and payload hash.  
  **Acceptance:**
  - [ ] All new tables enforce org isolation and forced RLS migration.
  - [ ] Existing Custom API schema remains compatible.
  - [ ] Execution record distinguishes in-progress, success, failed, rejected, and unknown outcome without storing unrestricted payloads.
  - [ ] Migration is additive and rollback-safe.
  **Verification:** `npm run db:generate --workspace=@voice/web` (review only), then focused schema/tenant tests; run the project migration check command documented for the environment without applying to production.  
  **Dependencies:** T01.  
  **Likely files:** `apps/web/src/db/schema/integration-actions.ts`; `apps/web/src/db/schema/integrations.ts`; `apps/web/src/db/schema/index.ts`; `apps/web/drizzle/0033_action_integrations.sql`; `apps/web/drizzle/meta/_journal.json`.  
  **Conflict gate:** inspect the existing dirty journal and migration set immediately before execution; use the next free migration index if 0033 is no longer free.  
  **Status (2026-12-01):** migration 0033, schema, and focused integrity tests are implemented and independently reviewed. 31 focused tests, migration-order test, and web typecheck pass. New tenant tables use forced RLS; grant and execution relationships are tenant-consistent; status-only historical updates remain allowed after related entities are deleted.

## Checkpoint 1 — contracts and persistence

- [x] T01-T03 focused tests pass.
- [x] `AgentSpec` old fixtures are unchanged.
- [x] Migration and forced-RLS SQL reviewed independently.
- [x] No existing Custom API behavior or table/column meaning changed.

## Phase 2: OAuth and provider connectors

- [x] **T04 — Build OAuth/security primitives around existing credential encryption**  
  **Scope M (5 files), MAI D.** Add state binding, PKCE, short-lived state cookie/signature, exact redirect validation, encrypted token bundle helpers, scope validation, and safe refresh/error normalization. Google uses the platform-owned OAuth client from env (GOOGLE_INTEGRATION_CLIENT_ID/SECRET; customers just click Connect with Google); Zoho uses per-workspace credentials entered in the app; do not reuse Better Auth credentials/tokens.  
  **Acceptance:**
  - [ ] Forged, expired, wrong-workspace, or wrong-provider state is refused.
  - [ ] PKCE verifier never reaches the browser response, LLM, logs, or audit data.
  - [ ] Token bundles are AES-GCM sealed with the existing key and connection binding.
  - [ ] Missing provider config produces a truthful non-connectable state.
  **Verification:** `npm test --workspace=@voice/web -- src/server/integrations/oauth.test.ts src/server/integrations/secrets.test.ts`; verify `.env.example` contains placeholders only.  
  **Dependencies:** T03.  
  **Likely files:** `apps/web/src/server/integrations/oauth.ts`; `apps/web/src/server/integrations/oauth.test.ts`; `apps/web/src/server/integrations/secrets.ts`; `apps/web/src/env.ts`; `.env.example`.  
  **Conflict gate:** `.env.example` and `env.ts` are edited by no other batch in this checkpoint.  
  **Status (2026-12-01):** implemented and independently security-reviewed. DB-backed single-use state, PKCE, exact callback/tenant binding, OAuth bundles, refresh rotation, scope checks, and 0034 forced RLS are covered by 45 passing focused tests and web typecheck. No security findings were reported.

- [x] **T05 — Implement separate customer Google OAuth flow**  
  **Scope M (4 files), MAI E.** Add authenticated start/callback routes that bind the flow to the workspace/user/provider, request minimum verified scopes, persist only encrypted tokens, and return a user-safe reconnect/result.  
  **Acceptance:**
  - [ ] OAuth is not the application's Google sign-in path.
  - [ ] Callback requires valid state/PKCE and tenant authorization.
  - [ ] Granted scopes and provider account identity are validated/saved; reduced scopes are not reported connected.
  - [ ] No access/refresh token appears in route response, audit, or logs.
  **Verification:** local route/service tests with fake token endpoint; `npm run typecheck --workspace=@voice/web`.  
  **Dependencies:** T04.  
  **Likely files:** `apps/web/src/app/api/integrations/google/start/route.ts`; `apps/web/src/app/api/integrations/google/callback/route.ts`; `apps/web/src/server/integrations/providers/google.ts`; `apps/web/src/server/integrations/providers/google.test.ts`.  
  **Status (2026-12-01):** implemented, tested, and security-reviewed. Owner/admin-only reconnect, same-subject enforcement, and atomic identity/token updates address the initial HIGH/MEDIUM findings. Full integration suite reports 94 passing tests and web typecheck passes.

- [x] **T06 — Implement Google Calendar availability and event create**  
  **Scope M (4 files), MAI F.** Use current official Calendar endpoints/scopes to implement free/busy availability and event creation behind catalog-defined operations. Normalize busy/alternatives/success/provider reference without raw response leakage.  
  **Acceptance:**
  - [ ] Availability validates time zone, interval, duration, and calendar configuration.
  - [ ] Create rejects missing attendee/date/time/duration details before network I/O.
  - [ ] Catalog configuration can require validated caller confirmation; a prompt alone cannot authorize a write.
  - [ ] Retry/idempotency behavior is provider-appropriate and ambiguous timeout is never blindly repeated.
  **Verification:** `npm test --workspace=@voice/web -- src/server/integrations/providers/google-calendar.test.ts` with mocked official-boundary responses; typecheck.  
  **Dependencies:** T05.  
  **Likely files:** `apps/web/src/server/integrations/providers/google-calendar.ts`; `apps/web/src/server/integrations/providers/google-calendar.test.ts`; `apps/web/src/server/integrations/catalog.ts`; `apps/web/src/server/integrations/providers/index.ts`.  
  **Status (2026-12-01):** implemented and independently reviewed. Deterministic event IDs reconcile duplicate inserts; provider/OAuth bodies are byte-bounded with timeout-through-read behavior. 22 focused and 164 integration tests, typecheck, and lint pass.

- [x] **T07 — Implement Google Sheets lead append/update**  
  **Scope M (4 files), MAI G.** Implement configured spreadsheet/range append and row/update operations using verified Sheets API semantics. Treat spreadsheet/range identifiers as trusted provider configuration, never LLM-selectable arbitrary URLs.  
  **Acceptance:**
  - [ ] Append accepts only the configured columns and validated lead fields.
  - [ ] Update requires an explicit row/resource identity and changed values; no silent broad-range overwrite.
  - [ ] Provider response is normalized to row/range/reference.
  - [ ] Unknown timeout is traceable and not silently duplicated.
  **Verification:** `npm test --workspace=@voice/web -- src/server/integrations/providers/google-sheets.test.ts`; typecheck.  
  **Dependencies:** T05.  
  **Likely files:** `apps/web/src/server/integrations/providers/google-sheets.ts`; `apps/web/src/server/integrations/providers/google-sheets.test.ts`; `apps/web/src/server/integrations/catalog.ts`; `apps/web/src/server/integrations/providers/index.ts`.  
  **Status (2026-12-01):** implemented and independently reviewed. Catalog targets and output align, caller confirmation and idempotency preconditions are required, and bounded body reads cover provider/OAuth responses. 24 focused and 164 integration tests, typecheck, and lint pass. Atomic duplicate claims remain T10.

- [x] **T08 — Implement separate Zoho customer OAuth flow**  
  **Scope M (4 files), MAI H.** Add region/account endpoint configuration, authenticated start/callback, state/PKCE protection, encrypted token persistence, and scope/account checks against verified Zoho documentation.  
  **Acceptance:**
  - [ ] Only the configured Zoho region/account domain is used; redirects and attacker-provided hosts are rejected.
  - [ ] Token response and account identity are validated; insufficient CRM scope remains reconnect/configuration required.
  - [ ] No credential appears in route response, call event, audit, or log.
  **Verification:** fake-boundary Zoho OAuth route/provider tests; typecheck.  
  **Dependencies:** T04.  
  **Likely files:** `apps/web/src/app/api/integrations/zoho/start/route.ts`; `apps/web/src/app/api/integrations/zoho/callback/route.ts`; `apps/web/src/server/integrations/providers/zoho.ts`; `apps/web/src/server/integrations/providers/zoho.test.ts`.  
  **Status (2026-12-01):** implemented and independently reviewed. Strict region/domain validation, account switching rejection, encrypted tokens, and minimum scopes are covered by 19 passing focused tests and web typecheck. No security findings were reported.

- [x] **T09 — Implement Zoho CRM lead create/update**  
  **Scope M (4 files), MAI I.** Add allowlisted create/update adapter operations, field mapping, response validation, and typed error normalization.  
  **Acceptance:**
  - [ ] Create accepts only catalog-mapped lead fields and returns a verified record ID.
  - [ ] Update requires an explicit known lead ID and allowed field subset.
  - [ ] Rate-limit/auth/provider failures become concise safe outcomes.
  - [ ] Inputs cannot supply arbitrary module, URL, token, HTTP method, or headers.
  **Verification:** `npm test --workspace=@voice/web -- src/server/integrations/providers/zoho-crm.test.ts`; typecheck.  
  **Dependencies:** T08.  
  **Likely files:** `apps/web/src/server/integrations/providers/zoho-crm.ts`; `apps/web/src/server/integrations/providers/zoho-crm.test.ts`; `apps/web/src/server/integrations/catalog.ts`; `apps/web/src/server/integrations/providers/index.ts`.  
  **Status (2026-12-01):** implemented and independently reviewed. Locked encrypted token refresh, one definite-401 retry, bounded provider/OAuth body reads, and strict normalized outcomes are covered. 24 focused and 164 integration tests, typecheck, and lint pass.

## Checkpoint 2 — provider contracts

- [ ] OAuth state/PKCE/security tests pass with no real network.
- [ ] Calendar, Sheets, and Zoho required operations pass fake-boundary contract tests.
- [ ] Custom API tests still pass unchanged.
- [ ] Every official endpoint/scope claim is source-verified and reflected in catalog metadata.

## Phase 3: secure execution and lifecycle

- [x] **T10 — Add atomic execution coordinator and dispatch native/custom actions**  
  **Scope M (5 files), MAI J.** Atomically claim an intent, hash input, dispatch native actions or the existing Custom API executor, persist provider reference/duration/status, and return a normalized result. Preserve the Custom API branch byte-for-byte in observable behavior where possible.  
  **Acceptance:**
  - [x] Same key + same hash replays/reconciles one result; same key + different hash fails.
  - [x] Concurrent requests cannot both perform a write.
  - [x] Timeout/outcome-unknown has an explicit terminal-safe trace and is not blindly retried.
  - [x] Custom GET/POST, auth, SSRF, timeout, redirect, and input validation behavior remains passing.
  **Verification:** `npm test --workspace=@voice/web -- src/server/integrations/execute.test.ts src/server/integrations/integrations.test.ts src/server/runtime/runtime.test.ts`; typecheck.  
  **Dependencies:** T02, T03, T06, T07, T09.  
  **Likely files:** `apps/web/src/server/integrations/execute.ts`; `apps/web/src/server/integrations/execute.test.ts`; `apps/web/src/server/integrations/integrations.ts`; `apps/web/src/server/runtime/runtime.ts`; `apps/web/src/server/runtime/runtime.test.ts`.
  **Status (2026-12-02):** complete. JSON 5xx responses no longer trigger ambiguous retries; duplicate waiters return non-retryable unknown without overwriting an active claim, and only claims older than 90 seconds reconcile to unknown. Final checks: 195 web integration/runtime tests, 44 focused Python runtime/flow tests, 345 full Python tests, web typecheck, lint/Ruff, and independent review with no findings.

- [ ] **T11 — Enforce action assignment, approved version, and live revocation**  
  **Scope M (5 files), MAI K.** Approval validates native catalog action, connection, scopes, required mapping, and policy. Runtime derives tenant/agent/version from the signed session, verifies the exact approved version, and checks current connection/grant state on every call.  
  **Acceptance:**
  - [ ] Another workspace/agent/version/action cannot execute by supplying arbitrary IDs.
  - [ ] Draft enablement does not silently change a live approved version.
  - [ ] Connection revocation or action disable blocks an already-issued tool immediately.
  - [ ] Missing/degraded scopes or credentials fail before provider I/O.
  **Verification:** focused `approval.test.ts` and `runtime.test.ts`, including revocation/tenant-negative cases; typecheck.  
  **Dependencies:** T10.  
  **Likely files:** `apps/web/src/server/agents/approval.ts`; `apps/web/src/server/agents/approval.test.ts`; `apps/web/src/server/integrations/access.ts`; `apps/web/src/server/runtime/runtime.ts`; `apps/web/src/server/runtime/runtime.test.ts`.
  **Status (2026-12-02):** implemented in the worktree, formal acceptance pending. Approved version/spec-hash checks, live grant and connection/credential checks before dispatch, replay authorization, trusted target binding, and migration 0036 (grant immutability, one-way revocation) exist. Mapping contract: the tool `input_schema` is authoritative for caller fields; static provider targets come from connection settings. Acceptance boxes stay unticked until the focused tenant, version, and revocation negative tests are confirmed in a final run. The native end-to-end flow is still incomplete: OAuth does not populate required Calendar/Sheets targets.

- [ ] **T12 — Add sanitized execution IDs and history trace to call flow**  
  **Scope M (5 files), MAI L.** Return execution ID/status/provider reference only; add that trace to existing call events and Python flow handling without exposing provider credentials/raw responses. Keep caller-visible success/failure based only on verified normalized result.  
  **Acceptance:**
  - [ ] Tool events correlate to one integration execution record.
  - [ ] Call events never contain token/header/full provider payload.
  - [ ] Voice runtime cannot fabricate success after pending/failed/unknown results.
  - [ ] Existing flow node/tool behavior remains compatible.
  **Verification:** focused TypeScript call/runtime tests and `cd services\voice; uv run pytest tests/test_flow.py tests/test_runtime_api.py -q`.  
  **Dependencies:** T10.  
  **Likely files:** `apps/web/src/lib/call-events.ts`; `apps/web/src/server/runtime/runtime.ts`; `apps/web/src/app/api/runtime/tools/[id]/execute/route.ts`; `services/voice/voice/flow.py`; `services/voice/tests/test_flow.py`.
  **Status (2026-12-02):** implemented. `runTool` returns `execution_id` (the integration_executions row id, set by the coordinator on claimed, replayed, and reconciled paths); Python flow adds it to the tool event as `execution`. The idempotency key and attempt key are not exposed. Calls rejected before a claim (invalid key, no integration) have no record and no id. A failed or unknown result stays `ok:false` with no `result` in the event and the model reply. Tests: runtime.test.ts (success and failed runs carry distinct ids), execute.test.ts, and test_flow.py (id on event; failure carries no result). 1192 web tests, 45 Python flow/runtime tests, and web typecheck pass. The tool call event stores tool input and a bounded result string, as before.

## Checkpoint 3 — runtime and security

- [ ] Tenant, signed-session, exact-version, live revocation, and missing-input negative tests pass.
- [ ] Idempotency concurrency and reused-key-different-payload tests pass.
- [ ] Raw secrets/provider payloads are absent from events/audit/UI.
- [ ] Python still delegates provider calls only to the dashboard endpoint.

## Phase 4: customer workflow UI

- [ ] **T13 — Turn the Integrations page into a truthful marketplace**  
  **Scope M (4 files), MAI M.** Render server catalog entries as tiles, showing only registered actions, truthful connection/health/assignment state, search/category/status filters, and a preserved Custom API path.  
  **Acceptance:**
  - [ ] No tile/action is advertised operational unless adapter registration exists.
  - [ ] Existing saved Custom API rows remain discoverable and manageable.
  - [ ] Connected-but-unassigned and reconnect-required states are distinct.
  - [ ] Empty and credential-not-configured states are explicit.
  **Verification:** focused page/component test; `npm run typecheck --workspace=@voice/web`.  
  **Dependencies:** T01, T05, T08.  
  **Likely files:** `apps/web/src/app/(app)/integrations/page.tsx`; `apps/web/src/app/(app)/integrations/integration-tile.tsx`; `apps/web/src/app/(app)/integrations/page.test.tsx`; `apps/web/src/app/(app)/integrations/test-status.tsx`.
  **Status (2026-12-02):** implemented, not accepted. The marketplace lists Calendar, Sheets, Zoho CRM, and Custom API; saved Custom API rows stay visible. 8 focused tests and lint passed earlier. No authenticated browser check was done (localhost redirected to sign-in).

- [ ] **T14 — Add provider-specific setup, connection, and action details**  
  **Scope M (5 files), MAI N.** Reuse existing design/page patterns for provider overview, verified setup/scopes, supported actions, safe reconnect/disconnect, and local action test. Do not create a generic instructions generator that hides provider differences.  
  **Acceptance:**
  - [ ] Detail pages show provider-specific official setup and only catalog-supported actions.
  - [ ] Test output is normalized and sanitized; secrets never round-trip.
  - [ ] Connect/reconnect starts the separate customer OAuth path.
  - [ ] Disconnect invalidates future execution immediately and retains history.
  **Verification:** focused provider-detail/test-panel tests; typecheck.  
  **Dependencies:** T05-T09, T13.  
  **Likely files:** `apps/web/src/app/(app)/integrations/[id]/page.tsx`; `apps/web/src/app/(app)/integrations/integration-form.tsx`; `apps/web/src/app/(app)/integrations/provider-setup.tsx`; `apps/web/src/app/(app)/integrations/test-panel.tsx`; `apps/web/src/app/(app)/integrations/integration-detail.test.tsx`.  
  **Conflict gate:** all five UI files are already dirty except the proposed new detail files; agent must merge current hunks.
  **Status (2026-12-02):** partly built. Provider setup entry pages link to OAuth and list supported actions; a setup form and disconnect exist. NOT built: a Zoho setup form and a local action test panel, so the test-output acceptance item is unmet. Not browser-verified.

- [ ] **T15 — Assign provider actions per agent through draft versioning**  
  **Scope M (5 files), MAI O.** Replace the current one-tool/one-integration choice with native connection/action selection plus policy/mapping controls; preserve Custom API connection selection. Enablement writes the draft, validates it, and requires normal approval/deployment. Explicit disable is recorded for immediate runtime revocation.  
  **Acceptance:**
  - [ ] Only connection-owned, catalog-valid actions can be selected.
  - [ ] Only assigned actions appear in the draft/approved spec exposed at runtime.
  - [ ] Draft edits do not affect the currently deployed version; explicit revocation does.
  - [ ] Required field mappings and policy checks block approval when incomplete.
  **Verification:** focused `agents/agents.test.ts`/`approval.test.ts` plus tools page test; typecheck.  
  **Dependencies:** T02, T11, T14.  
  **Likely files:** `apps/web/src/app/(app)/agents/[id]/(employee)/tools/page.tsx`; `apps/web/src/app/(app)/agents/[id]/tools/tools-form.tsx`; `apps/web/src/server/agents/tools.ts`; `apps/web/src/server/agents/agents.test.ts`; `apps/web/src/app/(app)/agents/[id]/tools/tools-form.test.tsx`.
  **Status (2026-12-02):** partly built. A native action picker exists on the agent tools page, with server selection/validation in `server/agents/tools.ts` and a default catalog policy. There is no per-agent policy or mapping UI. Not browser-verified.

- [x] **T16 — Expose sanitized per-integration execution history**  
  **Scope S/M (4 files), MAI P.** Query tenant-scoped execution records and show time, provider/action, agent, call, status, duration, provider reference, idempotency/retry summary, and safe diagnostics.  
  **Acceptance:**
  - [ ] Another workspace's history is unreachable.
  - [ ] No OAuth token, credential, authorization header, or raw provider payload is displayed.
  - [ ] User can distinguish success, failed, rejected, pending, and unknown.
  - [ ] History links only to calls/agents visible to the workspace.
  **Verification:** server query security test plus detail history component test; typecheck.  
  **Dependencies:** T03, T10, T12, T14.  
  **Likely files:** `apps/web/src/server/integrations/history.ts`; `apps/web/src/server/integrations/history.test.ts`; `apps/web/src/app/(app)/integrations/[id]/execution-history.tsx`; `apps/web/src/app/(app)/integrations/[id]/execution-history.test.tsx`.
  **Status (2026-12-02):** done: sanitized per-integration execution history exists with focused tests.

## Checkpoint 4 — complete customer workflow

- [ ] Marketplace, details, per-agent assignment, and history pass focused tests.
- [ ] UI claims match the executable catalog and provider configuration.
- [ ] Custom API remains a first-class, functioning path.
- [ ] Human approval UX, post-call actions, SMS, generic webhooks, and multi-account are not introduced.

## Phase 5: release hardening and verification

- [ ] **T17 — Run focused security and compatibility regression, fixing only task-caused failures**  
  **Scope M (≤5 files changed only if required), MAI Q.** Exercise catalog/unknown action, OAuth state/scope, SSRF, encrypted secrets, tenant isolation, exact version, revocation, idempotency, and Custom API compatibility. Add only missing focused security tests; do not “fix” unrelated dirty failures.  
  **Acceptance:**
  - [ ] Existing `integrations`, `http`, `secrets`, `approval`, and `runtime` focused suites pass.
  - [ ] No test secret or production token is present in assertions, fixtures, logs, or staged diff.
  - [ ] No known critical behavior gap remains for Release 1 in-scope writes.
  **Verification:**
  - `npm test --workspace=@voice/web -- src/server/integrations/*.test.ts src/server/agents/approval.test.ts src/server/runtime/runtime.test.ts`
  - `npm test --workspace=@voice/agent-config -- spec.test.ts`
  - `cd services\voice; uv run pytest tests/test_runtime_api.py tests/test_flow.py tests/test_spec.py -q`
  **Dependencies:** T13-T16.  
  **Likely files:** whichever existing focused test identifies; hard maximum five, otherwise split before editing.
  **Status (2026-12-02):** pending. Browser checks have not been run; the full security/compatibility regression has not been run as a task.

- [ ] **T18 — Verify Release 1 and record real-provider evidence**  
  **Scope S (no application code expected), MAI R + independent MAI reviewer.** Run typechecks, focused/full local suites, migration generation/check, secret diff scan, and authorized sandbox smoke tests. Update this ledger with exact command/outcomes and blocker status; do not claim full implementation without actual OAuth/action evidence.  
  **Acceptance:**
  - [ ] `@voice/web` typecheck and all affected focused tests pass.
  - [ ] `@voice/agent-config` typecheck/tests and Python focused tests pass.
  - [ ] Drizzle migration applies to an empty/test database and has forced RLS.
  - [ ] Real Google OAuth Calendar/Sheets and Zoho OAuth/create/update smoke evidence is recorded.
  - [ ] Diff review confirms only intended files and no secrets; Custom API regression passes.
  **Verification:** commands from T17 plus `npm run typecheck --workspace=@voice/web`, `npm run typecheck --workspace=@voice/agent-config`, project migration verification, and provider-specific authorized smoke scripts.  
  **Dependencies:** T17.  
  **Files:** implementation none expected; task files/status may be updated.  
  **Known current blockers:** provider accounts/credentials and official-scope verification were not available in this planning baseline.
  **Status (2026-12-02):** pending. No real Google OAuth/Calendar/Sheets or Zoho OAuth/create/update sandbox smoke test has been run; no provider accounts were used. Migration application and browser checks are also not done.

## Explicit MAI delegation batches

1. **Batch 1 — serial foundation:** MAI A (T01) → MAI B (T02) and MAI C (T03) only after T01. B/C must not edit the same files.
2. **Batch 2 — serial OAuth:** MAI D (T04) → MAI E (T05) and MAI H (T08) in parallel; T05/T08 must not edit `env.ts` or `.env.example`.
3. **Batch 3 — providers:** after T05, MAI F (T06) and MAI G (T07) may run in parallel but must serialize both `catalog.ts`/provider registry merges; MAI I (T09) follows T08.
4. **Batch 4 — serial runtime:** MAI J (T10) → MAI K (T11) and MAI L (T12) cannot run concurrently if both edit `runtime.ts`; prefer K then L.
5. **Batch 5 — UI contracts:** after runtime, MAI M (T13) → MAI N (T14) → MAI O (T15); MAI P (T16) may parallelize after T14 if it does not edit the same detail page.
6. **Batch 6 — verification:** MAI Q (T17) fixes task-caused focused failures; MAI R (T18) plus an independent MAI reviewer verifies evidence and final diff.

## One safe next implementation task

**T01 — Define the trusted provider/action catalog.**

It is read-only with respect to the dirty approval/runtime flow, has no database or OAuth side effects, stays within three files, and provides the contract every subsequent task depends on.
