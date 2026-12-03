# Action Integrations Release 1 Implementation Plan

## Status

- **Baseline/plan:** COMPLETE on 2026-12-01.
- **Implementation:** PENDING. This phase changes no application code or migrations.
- **Authoritative task ledger:** `tasks/action-integrations-todo.md`.
- **Active unrelated ledgers left untouched:** `tasks/plan.md` and `tasks/todo.md`.

## Release 1 contract

Release 1 extends the existing integration and real-time tool path; it does not replace it.

Included:

1. A truthful, data-driven marketplace for Custom API, Google Calendar, Google Sheets, and Zoho CRM.
2. Separate customer Google OAuth, then Calendar availability and event creation.
3. Google Sheets lead append and update.
4. Zoho CRM lead create and update.
5. Conditional per-agent action assignment and a draft/approval/deploy lifecycle.
6. Runtime approval/version, connection, scope, revocation, and action checks.
7. Idempotent execution, sanitized execution trace, and customer history.

Explicitly excluded:

- SMS or messaging providers.
- Post-call action execution.
- Calendar reschedule/cancel.
- Generic provider webhooks, public action webhooks, or public API webhooks.
- Multiple provider accounts per workspace.
- Human-approval UX or deferred human approval.

Data writes execute synchronously after all required backend-validated fields are complete. Policy-requiring confirmation must be represented as validated input/state, not merely prompt text. No human-approval flow is introduced in Release 1.

## Baseline findings

Existing code already supplies the reusable security and runtime foundation:

- `apps/web/src/server/integrations/integrations.ts`: tenant-scoped Custom API CRUD, AES-GCM credential references, schema validation, and tool execution.
- `apps/web/src/server/integrations/http.ts`: SSRF/private-address protection, DNS-rebinding checks, no redirects, timeout, and 64 KB cap.
- `packages/agent-config/spec.ts` and `services/voice/voice/spec.py`: mirrored, strict `AgentSpec`/tool schemas.
- `apps/web/src/server/runtime/runtime.ts`, the runtime execute route, and Python `flow.py`/`runtime_api.py`: signed-session, exact-version tool execution in the dashboard backend.
- `apps/web/src/server/agents/approval.ts`: immutable approved versions and deployment checks.
- `apps/web/src/db/schema/calls.ts` and `lib/call-events.ts`: call-level event history.

The current `Tool.integration_id` is the sole connection binding. Release 1 should extend it additively with an optional native logical action/policy contract; existing Custom API tools must continue to parse and dispatch exactly as before.

## Architecture decisions

1. **One catalog and one dispatcher.** The catalog owns provider/action truth. Adapter identifiers come from the catalog, and the UI renders only registered, implemented actions. The runtime still enters through the existing `runTool`/`executeTool` path.
2. **One credential store.** OAuth JSON credentials use the existing `integration_credentials` AES-256-GCM envelope, bound to the integration/connection ID. Google sign-in tokens are never reused.
3. **Separate customer credentials.** Google Calendar/Sheets use one platform-owned Google integration client (`GOOGLE_INTEGRATION_CLIENT_ID/SECRET`, operator-configured); Zoho client credentials are per-workspace, entered in the app. Never consume `GOOGLE_CLIENT_ID` used by Better Auth for Calendar/Sheets.
4. **Approved snapshot + live revocation.** Action configuration is stored in the AgentSpec draft and frozen in an approved version. Runtime execution derives agent/version identity from the signed session and also reads live connection/action status, so revocation or disabling takes effect immediately without mutating the frozen version.
5. **Atomic idempotency.** `integration_executions` has a tenant-scoped unique idempotency key and request hash. Claim before provider I/O; reject a reused key with different payload; return/reconcile the existing result for duplicate intent. Do not blindly retry non-idempotent writes.
6. **Provider-specific, server-only adapters.** Adapters accept only catalog-defined logical actions and validated typed inputs. Model output cannot select methods, hosts, headers, paths, or OAuth tokens.
7. **Synchronous Release 1.** All approved actions return one terminal normalized result. Unknown timeouts remain `unknown`/failed in trace and are not replayed unless the provider supports an idempotent mechanism.
8. **No parallel history.** Execution history links `call`, `agent`, `version`, integration/connection, action, and existing audit/call events.
9. **Migrations are additive.** Preserve current Custom API columns and rows; add provider/action/connection state and history without renaming or repurposing the existing endpoint model.

## Capability map

| Module | Responsibility | Depends on |
|---|---|---|
| `trusted-catalog` | Provider/action metadata, support flags, schemas, risk/idempotency policy | — |
| `versioned-contract` | Additive AgentSpec action/policy fields in TypeScript/Python | `trusted-catalog` |
| `connection-store` | Native connection metadata, token storage, RLS execution history | `trusted-catalog` |
| `oauth-foundation` | State, PKCE, callback validation, token refresh, secret storage | `connection-store` |
| `google-connection` | Google customer OAuth connection shared by Calendar and Sheets | `oauth-foundation` |
| `provider-adapters` | Calendar, Sheets, Zoho adapters and normalized responses | `google-connection`, `connection-store` |
| `execution-runtime` | Dispatch, permission/revocation, idempotency, trace | `versioned-contract`, `provider-adapters` |
| `marketplace-ui` | Truthful discovery, connection details, assignment, history | All server contracts above |

Build order: `trusted-catalog` → `versioned-contract` + `connection-store` → `oauth-foundation` → `google-connection` → provider adapters → `execution-runtime` → `marketplace-ui`.

## Risk and overlap report

| Risk | Level | Mitigation / overlap rule |
|---|---:|---|
| The worktree has extensive unrelated dirty agent, runtime, flow, integration UI, and Python changes. | **High** | Agents must merge hunks into current files, inspect diff immediately before editing, and never reset/stash/restore. File-owner locks below are mandatory. |
| `approval.ts`, `approval.test.ts`, runtime session/http, AgentSpec, Python runtime, and integration pages are already modified. | **High** | Do not batch these with provider connector work. Re-read the working tree and `git diff` at task start; reapply only the intended hunk. |
| `.env.example` is modified. | **High** | One security-owned merge task updates only clearly named integration OAuth variables; preserve existing lines and do not copy secrets. |
| `apps/web/drizzle/meta/_journal.json` is modified and migration 0032 exists. | **High** | Generate one new migration only after schema review; merge rather than overwrite the dirty journal. If 0033 is claimed when work starts, use the next unique index. |
| `tasks/plan.md` and `tasks/todo.md` contain active work. | **High** | Never edit them. This initiative uses only the two action-integrations files. |
| Existing Google credentials may be mistaken for integration consent. | **High** | Use distinct environment names, scopes, redirect URI, state cookie, and token envelope. Add negative tests proving sign-in credentials cannot authorize integrations. |
| Duplicate Calendar/Sheets/Zoho writes on retries or ambiguous timeout. | **High** | Atomic claim + hash before I/O, provider idempotency support where available, terminal/unknown statuses, bounded retry only for declared safe reads. |
| Runtime receives provider/action truth from stale approved specs. | **High** | Exact version selects allowed action; live tenant connection, active state, granted scope, and per-agent action revocation are checked on every execution. |
| Marketplace can advertise adapters not yet functional. | **High** | Tiles/actions derive from registered implementations. Unsupported actions are absent; no marketing “coming soon” is treated as operational. |
| External OAuth/provider details may drift. | **High** | First provider task verifies current official Google Calendar/Sheets and Zoho CRM docs and records exact endpoints/scopes in adapter tests; no invented URL/scope. |
| Live sandbox credentials are unavailable for this baseline. | **Medium** | Unit/contract tests mock provider boundaries now. A release blocker remains: one real OAuth connection and each required action must be validated in authorized sandbox/test accounts before claiming shipped. |
| Calls and tools currently preserve raw input and string results. | **High** | Execution table/call events must store only a sanitized allowlisted summary, never tokens, headers, arbitrary request bodies, or unrestricted provider responses. |

## Concrete file ownership

No two MAI batches may concurrently edit a shared file.

### Shared contracts and persistence

- Catalog owner, T01: `apps/web/src/server/integrations/catalog.ts`, `catalog.test.ts`.
- Agent contract owner, T02: `packages/agent-config/spec.ts`, `spec.test.ts`, `agent-spec.schema.json`; `services/voice/voice/spec.py`, `tests/test_spec.py`.
- Schema owner, T03: `apps/web/src/db/schema/integration-actions.ts`, `integrations.ts`, `index.ts`; `apps/web/drizzle/0033_action_integrations.sql`; `apps/web/drizzle/meta/_journal.json`.
- OAuth/security owner, T04-T05: `apps/web/src/server/integrations/oauth.ts`, `oauth.test.ts`, `providers/google.ts`; Google start/callback routes; `env.ts` and `.env.example`.

### Provider adapters

- Calendar: `apps/web/src/server/integrations/providers/google-calendar.ts`, `google-calendar.test.ts`.
- Sheets: `apps/web/src/server/integrations/providers/google-sheets.ts`, `google-sheets.test.ts`.
- Zoho OAuth: `apps/web/src/server/integrations/providers/zoho.ts` and Zoho start/callback routes.
- Zoho adapter: `apps/web/src/server/integrations/providers/zoho-crm.ts`, `zoho-crm.test.ts`.
- The adapter registry in `catalog.ts` is edited serially after each connector; no provider agent edits it in parallel.

### Runtime and lifecycle

- Execution owner: `apps/web/src/server/integrations/execute.ts`, `execute.test.ts`, `integrations.ts`.
- Runtime owner: `apps/web/src/server/runtime/runtime.ts`, `runtime.test.ts`.
- Approval/revocation owner: `apps/web/src/server/agents/approval.ts`, `approval.test.ts`, plus the connection/action status read service.
- Trace owner: `apps/web/src/lib/call-events.ts`, `apps/web/src/server/calls/calls.ts`, Python `voice/flow.py`, and their focused tests.

### UI

- Marketplace: `apps/web/src/app/(app)/integrations/page.tsx` and a focused page/component test.
- Provider details: `apps/web/src/app/(app)/integrations/[id]/page.tsx`, integration form/test panel, and focused test.
- Agent assignment: `apps/web/src/app/(app)/agents/[id]/(employee)/tools/page.tsx`, `apps/web/src/app/(app)/agents/[id]/tools/tools-form.tsx`, `apps/web/src/server/agents/tools.ts`, and focused tests.
- History: integration detail/history components plus a server query service; execution UI must not expose raw provider payloads or credentials.

## Dependency graph

```text
T01 catalog
 ├─> T02 AgentSpec contract
 ├─> T03 persistence/history schema
 │    └─> T04 OAuth primitives
 │         ├─> T05 Google OAuth ─┬─> T06 Calendar
 │         │                    └─> T07 Sheets
 │         └─> T08 Zoho OAuth ───> T09 Zoho CRM
 │
 └──────────── T02 + T06/T07/T09 + T03 ─> T10 execution core
                                             ├─> T11 approval/revocation
                                             ├─> T12 trace
                                             ├─> T13 marketplace
                                             ├─> T14 detail/setup
                                             ├─> T15 agent assignment
                                             └─> T16 history
T17 security/compatibility regression ─> T18 release verification
```

## Release 1 checkpoints

1. **Contract checkpoint (after T03):** catalog, strict TS/Python specs, additive schema, and migration review are testable without provider APIs.
2. **Connection checkpoint (after T09):** OAuth state/PKCE and adapter tests pass with fake HTTP responses; Custom API remains unchanged.
3. **Runtime checkpoint (after T12):** approved-version selection, immediate revocation, atomic idempotency, and sanitized trace pass focused tests.
4. **UI checkpoint (after T16):** marketplace claims match catalog registrations; actions can be assigned only to valid agents/connections; history is safe.
5. **Release candidate (T17-T18):** focused tests, typechecks, migration checks, and official-provider sandbox smoke evidence are recorded. No full release claim without real OAuth/action execution.

## Exact baseline commands and outcomes

Executed from the repository root unless noted:

```text
npm test --workspace=@voice/web -- src/server/integrations/integrations.test.ts src/server/agents/approval.test.ts src/server/runtime/runtime.test.ts src/lib/flow/ops.test.ts src/lib/flow/phases.test.ts 'src/app/(app)/agents/[id]/(employee)/flow/page.test.tsx'
6 files passed; 71 tests passed; 8.62s.

npm test --workspace=@voice/agent-config -- spec.test.ts
1 file passed; 63 tests passed; 0.881s.

cd services\voice
uv run pytest tests/test_runtime_api.py tests/test_flow.py -q
19 tests passed; 2 deprecation warnings; 18.07s.
```

No external API was contacted: TypeScript uses the existing mock/fake boundaries, and Python tests are local.

Baseline warnings:

- `pytest-asyncio` loop-scope configuration is unset.
- Pipecat's async flow handler signature and `AudioContextTTSService` are deprecated. These are unrelated to Action Integrations.

## Blockers before a Release 1 claim

- Authorized Google customer OAuth test credentials and at least one Calendar/Sheets test account.
- Authorized Zoho CRM sandbox/test credentials and a lead record usable for update tests.
- Current official API/scope verification for every provider action.
- A clean migration merge against the active dirty Drizzle journal.
- Real end-to-end evidence: OAuth callback, token refresh/revocation, and actual Calendar/Sheets/Zoho action response.

## MAI delegation policy

Every batch is for an explicitly named MAI Code 2 implementation agent, with a maximum of five likely files and a hard no-overwrite/no-unrelated-edit instruction. The coordinating agent must:

1. Pass the exact task ID, this plan, relevant source excerpts, dirty-path overlap warning, acceptance criteria, and verification command.
2. Require TDD: write the focused failing test first, implement, then run the focused command.
3. Assign only non-overlapping files in parallel.
4. Serialize shared edits to `catalog.ts`, `integrations.ts`, `approval.ts`, `runtime.ts`, AgentSpec, migration journal, UI detail page, and Python `flow.py`.
5. Independently verify `git diff` and tests; do not accept an agent's completion statement alone.

The first safe implementation task is **T01: define the trusted provider/action catalog**.
