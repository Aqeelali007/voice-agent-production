# Implementation Plan: tenancy-auth

Status: **PARKED 2026-11-09**: the founder chose to build the single-admin prototype first ([SPEC-prototype.md](../../SPEC-prototype.md)). Spec: [SPEC-tenancy-auth.md](../../SPEC-tenancy-auth.md). Tasks: [tenancy-auth-todo.md](tenancy-auth-todo.md).

## Overview
Scaffold the Next.js app and local Postgres, then build auth and tenancy as vertical slices: signup creates a workspace, then login and reset, Google, isolation, invites, roles, switching. Each slice ships its schema, API, UI and tests together. The riskiest pieces go first: running RLS through Drizzle, and the Better Auth organization plugin.

## Architecture Decisions
- **Workspace = Better Auth "organization".** We reuse its `organization`, `member` and `invitation` tables instead of writing our own. "Workspace" is the product word; "organization" is the library's.
- **RLS via a per-transaction setting.** `withWorkspace(id, tx => …)` runs `set_config('app.workspace_id', id, true)` inside the transaction. Policies compare `workspace_id` with `current_setting('app.workspace_id')`. The app connects as a **non-superuser** role, because superusers bypass RLS.
- **Two DB roles:** `migrator` (owns the schema, runs migrations) and `app` (runtime, RLS applies).
- **Email in dev:** with no `RESEND_API_KEY` set, emails are printed to the server console, so you can build without a Resend account.
- **Dashboard shell:** only a minimal signed-in page here. Navigation and layout belong to the `web-app` spec.

## Task List
### Phase 1: Foundation
- [ ] T1: Scaffold `apps/web` with local Postgres
- [ ] T2: Drizzle, DB roles, `withWorkspace` and RLS proven by a test

### Checkpoint A: foundation (typecheck, lint, test, build green; RLS test passes)

### Phase 2: Identity
- [ ] T3: Email signup creates user, workspace and owner
- [ ] T4: Login, logout, session persistence, password reset
- [ ] T5: Google sign-in

### Checkpoint B: a user can sign up and get back in, both ways

### Phase 3: Tenancy
- [ ] T6: `requireWorkspace`, role checks and the isolation test
- [ ] T7: Invite by email and accept
- [ ] T8: Change roles and remove members
- [ ] T9: Workspace switcher

### Checkpoint C: every role rule and the isolation test pass

### Phase 4: Proof
- [ ] T10: Playwright end-to-end flow

### Checkpoint D: all 6 spec success criteria met; ready for review

## Risks and Mitigations
| Risk | Impact | Mitigation |
|---|---|---|
| Docker Desktop not installed yet | High (blocks T2) | Install it before T2. T1 doesn't need it. |
| Better Auth / Drizzle APIs differ from what I remember | Med | Check the official docs at the start of each task (source-driven) and pin versions. |
| RLS silently bypassed (superuser connection, pooled sessions) | High | Non-superuser `app` role; `set_config(..., true)` is scoped to the transaction; T2's test fails if RLS is off. |
| Project folder is inside **OneDrive**: syncing `node_modules` slows installs and can lock files | Med | Pause OneDrive sync for this folder, or exclude `node_modules` / `.next`. If that's still a problem, move the repo outside OneDrive. |
| Node 20.17 too old for the chosen Next.js version | Low | Check Next's minimum Node version in T1; upgrade Node to the current LTS if needed. |

## Open Questions
None. The spec's four questions were resolved with the defaults.
