# Tasks: tenancy-auth

PARKED. Plan: [tenancy-auth-plan.md](tenancy-auth-plan.md). Tasks are done in order. A task is done only when its Verify steps pass.
All commands run in `apps/web`.

## Phase 1: Foundation

- [ ] **T1: Scaffold `apps/web` with local Postgres**
  - Acceptance: Next.js (App Router, TS strict, Tailwind 4, ESLint) runs on :3000; Vitest is set up with one smoke test; `docker-compose.yml` (repo root) defines Postgres 16; `.env.example` lists every variable; `.gitignore` covers `.env`, `node_modules`, `.next`.
  - Verify: `npm run typecheck && npm run lint && npm test && npm run build`; open http://localhost:3000.
  - Files: `apps/web/*` (scaffold), `docker-compose.yml`, `.env.example`, `.gitignore`. Size: M (most files are generated)

- [ ] **T2: Drizzle, DB roles, `withWorkspace` and RLS proven by a test**
  - Acceptance: `db:generate` / `db:migrate` work; the migration creates the `migrator` and `app` roles; `withWorkspace` sets `app.workspace_id` per transaction; a test-only table with an RLS policy returns only the current workspace's rows, and zero rows when no workspace is set.
  - Verify: `docker compose up -d`, `npm run db:migrate`, `npm test` (RLS test).
  - Files: `src/db/client.ts`, `src/db/with-workspace.ts`, `drizzle.config.ts`, `drizzle/0000_*.sql`, `tests/rls.test.ts`. Size: M
  - Needs: Docker Desktop installed.

### Checkpoint A
- [ ] typecheck, lint, test, build all green; RLS test passes; review with the founder.

## Phase 2: Identity

- [ ] **T3: Email signup creates user, workspace and owner**
  - Acceptance: signup form (name, email, password, business name) → user, workspace and `owner` membership in one flow; lands on a minimal `/dashboard` showing the business name; duplicate email is rejected with a clear message; input validated with zod.
  - Verify: `npm test` (signup integration test); manual signup in the browser.
  - Files: `src/server/tenancy-auth/auth.ts`, `src/app/api/auth/[...all]/route.ts`, `src/db/schema/tenancy-auth.ts`, `src/app/(auth)/signup/page.tsx`, `src/app/dashboard/page.tsx`. Size: M

- [ ] **T4: Login, logout, session persistence, password reset**
  - Acceptance: login and logout work; the session survives a browser restart; logout invalidates the session server-side; the reset email (printed to the console in dev) sets a new password, and its link works once.
  - Verify: `npm test` (session and reset tests); manual: log in, restart the browser, still signed in.
  - Files: `src/app/(auth)/login/page.tsx`, `src/app/(auth)/reset/page.tsx`, `src/server/tenancy-auth/email.ts`, `tests/session.test.ts`. Size: M

- [ ] **T5: Google sign-in**
  - Acceptance: "Continue with Google" signs up a new user (then asks for a business name) or signs in an existing one; with no Google keys in `.env`, the button is hidden rather than broken.
  - Verify: manual, with the founder's Google OAuth client in `.env`.
  - Files: `src/server/tenancy-auth/auth.ts`, login and signup pages. Size: S
  - Needs: the founder creates the Google OAuth client.

### Checkpoint B
- [ ] Sign up and get back in with email and with Google; all tests green; review.

## Phase 3: Tenancy

- [ ] **T6: `requireWorkspace`, role checks and the isolation test**
  - Acceptance: `requireWorkspace(req, minRole)` returns 401 with no session and 403 when the role is too low; `hasRole` is unit-tested; the isolation test proves workspace A gets zero of workspace B's rows through the API and through RLS.
  - Verify: `npm test`.
  - Files: `src/server/tenancy-auth/context.ts`, `src/server/tenancy-auth/roles.ts`, `tests/roles.test.ts`, `tests/isolation.test.ts`. Size: M

- [ ] **T7: Invite by email and accept**
  - Acceptance: an owner or admin invites by email and role; the invite link expires after 7 days and works once; the invitee (new or existing user) joins the workspace; a member gets 403 when trying to invite.
  - Verify: `npm test` (invite tests); manual: two browsers.
  - Files: `src/app/dashboard/members/page.tsx`, `src/app/invite/[token]/page.tsx`, `src/server/tenancy-auth/invites.ts`, `tests/invites.test.ts`. Size: M

- [ ] **T8: Change roles and remove members**
  - Acceptance: only the owner changes roles; owner and admin can remove members; the last owner can't be removed or demoted; every rule in the spec's role table has a test.
  - Verify: `npm test`.
  - Files: `src/app/dashboard/members/page.tsx`, `src/server/tenancy-auth/members.ts`, `tests/members.test.ts`. Size: S

- [ ] **T9: Workspace switcher**
  - Acceptance: a user in two workspaces switches between them; the active workspace persists in the session; data shown changes with it.
  - Verify: `npm test`; manual switch.
  - Files: `src/app/dashboard/workspace-switcher.tsx`, `src/server/tenancy-auth/context.ts`. Size: S

### Checkpoint C
- [ ] Every role rule and the isolation test pass; review.

## Phase 4: Proof

- [ ] **T10: Playwright end-to-end flow**
  - Acceptance: one test covers sign up → land in workspace → invite → second user accepts → switch workspace → log out.
  - Verify: `npm run test:e2e`.
  - Files: `playwright.config.ts`, `e2e/tenancy.spec.ts`. Size: S

### Checkpoint D
- [ ] All 6 success criteria in SPEC-tenancy-auth.md met; `/review` before moving on to `web-app`.
