# Spec: tenancy-auth

Status: **SUPERSEDED 2026-11-10** by [SPEC-platform.md](SPEC-platform.md), which adopts its Better Auth, Postgres and RLS design (Google sign-in only for now). Kept as history.
Because this is the first module, this spec also sets the platform-wide stack, commands, structure, style and boundaries. Later specs reference these sections instead of repeating them.

## Objective

A business owner signs up, gets a **workspace** (one tenant = one business), and can invite teammates. Every piece of data created later (agents, docs, leads, calls) belongs to exactly one workspace. Nobody can see another workspace's data, even through a bug in one query.

**User stories**
1. As a business owner, I sign up with email + password or with Google, name my business, and land in my empty workspace.
2. As an owner, I invite a teammate by email; they accept, set a password (or use Google), and join my workspace.
3. As an owner, I give each member a role: `owner`, `admin` or `member`.
4. As a user, I log in, stay logged in across visits, log out, and reset a forgotten password by email.
5. As a user of two businesses, I switch between workspaces.

**Roles (v1)**

| Action | owner | admin | member |
|---|---|---|---|
| Use agents, campaigns, calls | ✓ | ✓ | ✓ |
| Create and edit agents, uploads, integrations | ✓ | ✓ | ✓ |
| Invite and remove members | ✓ | ✓ | — |
| Change roles, rename or delete the workspace | ✓ | — | — |

## Tech Stack (platform-wide, TypeScript side)

| Concern | Choice | Why |
|---|---|---|
| Runtime | Node 20 LTS (installed: 20.17) | already on the machine |
| App | **Next.js** (App Router) for both the dashboard and the HTTP API | one deployable TS app for a 2-person team |
| Auth | **Better Auth** with its organization plugin | self-hosted (user data stays in our India-region DB, for DPDP); orgs, members, roles and invitations built in |
| DB | **PostgreSQL 16** | durable store from the architecture |
| ORM and migrations | **Drizzle** | typed SQL; plain SQL migrations reviewable in PRs |
| Isolation backstop | Postgres **row-level security** on `workspace_id` | a forgotten `where` clause can't leak data |
| Email | Resend (transactional: invites, password reset) | simplest API; swappable |
| UI | Tailwind 4 + shadcn/ui | same Tailwind as the explorer |
| Tests | Vitest (unit and integration against a real Postgres), Playwright (end-to-end) | |
| Package manager | npm | already in use |

The Python voice runtime gets its own stack section in `SPEC-voice-runtime.md`.
Before code is written, check the exact versions and each library's APIs (Better Auth organization plugin, Drizzle RLS, Next.js middleware) against their official docs (source-driven-development).

## Commands

```
npm install
npm run dev            # Next.js on http://localhost:3000
npm run db:generate    # drizzle-kit generate (SQL migration from schema)
npm run db:migrate     # drizzle-kit migrate
npm test               # vitest run
npm run test:e2e       # playwright test
npm run lint           # next lint
npm run typecheck      # tsc --noEmit
npm run build          # next build
```

## Project Structure

```
CAPABILITY-MAP.md, SPEC-*.md     specs (one per module id)
docs/intent/                     confirmed intent
docs/adr/                        architecture decision records
apps/web/                        Next.js dashboard + API
  src/app/                       routes (dashboard pages, /api/*)
  src/server/<module-id>/        server logic per module (e.g. tenancy-auth/)
  src/db/schema/<module-id>.ts   Drizzle tables per module
  drizzle/                       generated SQL migrations
  tests/                         vitest integration tests
  e2e/                           playwright tests
services/voice/                  Python voice runtime (later module)
.env.example                     every variable, no values; real .env is never committed
```

## Code Style

TypeScript strict mode, ESLint (Next.js config) and Prettier defaults. Server code reads the workspace from the session, never from request input:

```ts
// src/server/tenancy-auth/context.ts
export async function requireWorkspace(req: Request, minRole: Role = 'member') {
  const session = await auth.api.getSession({ headers: req.headers })
  if (!session?.session.activeOrganizationId) throw new HttpError(401, 'not signed in')
  const member = await getMember(session.user.id, session.session.activeOrganizationId)
  if (!member || !hasRole(member.role, minRole)) throw new HttpError(403, 'forbidden')
  return { userId: session.user.id, workspaceId: member.organizationId, role: member.role }
}
```

- Files `kebab-case.ts`, React components `PascalCase.tsx`, DB columns `snake_case`.
- Every tenant-owned table has `workspace_id uuid not null` and an RLS policy. Queries run inside `withWorkspace(workspaceId, tx => ...)`, which sets `app.workspace_id` for that transaction.
- Errors at the API boundary come back as `{ error: { code, message } }`, never as stack traces.

## Testing Strategy

- **Integration (Vitest + real Postgres):** signup creates the user, workspace and owner membership; invite → accept; role checks for every row of the role table; **isolation test**: workspace A's session gets zero rows from workspace B's data via the API and via direct queries under RLS.
- **Unit:** `hasRole`, invite token expiry.
- **E2E (Playwright):** sign up → land in workspace → invite → second user accepts → switch workspace → log out.
- Coverage: every role rule and the isolation test are mandatory. No numeric coverage target yet (to be set in `/constraints`).

## Boundaries

- **Always:** run typecheck, lint and tests before a commit; put `workspace_id` and RLS on every tenant table; validate all input at the API boundary (zod); hash passwords via the auth library, never by hand.
- **Ask first:** adding a dependency, schema changes outside the current module, changing auth providers, anything touching production data.
- **Never:** commit `.env` or keys; read `workspace_id` from client input; disable RLS to make a test pass; log passwords, tokens or full phone numbers.

## Success Criteria

1. A new user signs up (email or Google), names a business, and lands in an empty dashboard in under 1 minute.
2. Invite → accept works by email; the invite link expires after 7 days and can be used once.
3. Each permission in the role table is enforced by the API (403 otherwise), and a test covers each one.
4. The isolation test passes: no API route or RLS-scoped query returns another workspace's rows.
5. Sessions persist across browser restarts, logout ends the session server-side, and password reset works by email.
6. `npm run typecheck`, `lint`, `test`, `test:e2e` and `build` all pass.

## Out of scope (this module)

Billing and plans, SSO/SAML, 2FA, phone-OTP login, audit log, API keys (those belong to `integrations`), workspace deletion with data export (v1 only marks the workspace deleted).

## Decisions (were open questions)

1. **Local Postgres:** the founder installs Docker Desktop. Postgres (and later Redis) run from `docker-compose.yml`.
2. **Phone-OTP login:** deferred to after v1 (SMS in India needs DLT template registration).
3. **Email provider:** Resend.
4. **Google sign-in:** in v1. The founder creates the Google OAuth client and puts its ID and secret in `.env`.
