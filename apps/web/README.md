# Dashboard (control plane)

The web app and its API: landing page, Google sign-in, workspaces, and (as the phases land) the agent builder,
flow editor, testing and monitoring. Next.js (App Router), Tailwind 4 + shadcn/ui, Postgres via Drizzle, Better
Auth. Part of the npm workspace at the repo root. Spec: [SPEC-platform.md](../../SPEC-platform.md).

## Run

```
docker compose up -d   # from the repo root: Postgres + pgvector on localhost:5432
npm install            # from the repo root, once
npm run dev            # http://localhost:3000 (applies DB migrations first)
npm test               # vitest, on an in-memory Postgres (PGlite); no Docker needed
npm run typecheck && npm run lint && npm run build
npm run format         # prettier
npm run db:generate    # after changing src/db/schema/: writes a SQL migration to drizzle/
```

Sign-in needs `BETTER_AUTH_SECRET` and a Google OAuth client (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) in the
repo-root `.env`; see `.env.example`.

### Google Calendar and Sheets (operator setup, once per platform)

Customers click "Connect with Google"; they never enter keys. The platform owns one Google OAuth client:

1. In Google Cloud Console create (or pick) a project, then enable the **Google Calendar API** and **Google Sheets API**.
2. Configure the **OAuth consent screen** (app name, support email, privacy policy URL) and add the scopes
   `.../auth/calendar.events`, `.../auth/calendar.events.freebusy`, `.../auth/spreadsheets`, `openid`, `email`.
3. Create an **OAuth client ID** of type _Web application_ (separate from the sign-in client) and add the authorized redirect URI
   `<BETTER_AUTH_URL>/api/integrations/google/callback` (or the value of `GOOGLE_INTEGRATION_REDIRECT_URI`).
4. Set `GOOGLE_INTEGRATION_CLIENT_ID`, `GOOGLE_INTEGRATION_CLIENT_SECRET` (and `CREDENTIALS_KEY`) in `.env`, then restart.
5. Before public launch, submit the app for Google **OAuth verification** (the scopes are sensitive). Unverified apps show a warning
   screen and are limited to 100 test users; add testers under the consent screen's Test users while in Testing.

Until the env vars are set, the Google tiles say "This integration is not available right now" and the server logs a warning.
Zoho CRM keeps per-workspace credentials entered in the app.

## Where things are

| Path                            | What                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `src/app/page.tsx`, `sign-in/`  | Public pages: home, sign-in                                                            |
| `src/app/(app)/`                | The signed-in app (sidebar layout): overview, agents, settings                         |
| `src/server/agents/`            | Agents and versions (`agents.ts`), the status lifecycle (`lifecycle.ts`)               |
| `src/server/agents/approval.ts`, `agents/[id]/review/` | Review and approval: every part checked, the version frozen, the runtime's health checked, then offline |
| `src/lib/versions.ts`           | What changed between two versions, in words (the agent page's version list, the review page) |
| `src/server/agents/deployments.ts`, `agents/[id]/health-check.tsx` | Going online and offline, health re-checks (`DEGRADED`), and putting an earlier version back in use |
| `src/server/calls/`, `src/app/api/runtime/call/`, `(app)/calls/` | Call history: the runtime reports each call's start and end, the summary after it, the call list and each call's page |
| `src/server/calls/analytics.ts`, `filters.ts`, `(app)/analytics/`, `components/stat-tiles.tsx` | Analytics: the brief's call metrics and charts for a period, agent, language and outcome; the filters the call list shares for drill-down; the overview's call tiles |
| `src/server/rate-limit.ts`, `src/server/workspace.ts`, `src/app/api/export/` | Per-user rate limits; the workspace's call retention and data export (Settings) |
| `src/server/builder/`           | The AI builder: `model.ts` (the only model-provider code: Claude, or Sarvam until a Claude key is set; a whole agent is one request with no retries, up to 64,000 output tokens on Claude and 32,000 on Sarvam, with timeouts of 10 minutes and 295 seconds; none of this has been tried against the live providers), prompts, schemas, `build-agent.ts` and `fix-flow.ts` (answers and flow fixes, in code), `builder.ts` (the AI builder for existing agents); `requirements.ts` (what must be known before generating, and checks on hours, time zone and call length) |
| `src/lib/agent-templates.ts`, `agents/new/`, `src/server/creation/` | Create agent in 3 steps (describe, answer questions, review the prompt and flow, then Create Agent): industry templates fill in an editable description; progress is saved in `creation_sessions` |
| `src/lib/setup-progress.ts`, `components/setup-progress.tsx` | The setup steps shown on each setup page, derived from the agent's state: Describe, Questions, Review and create for a new agent, then Call flow, Voice, Test, Review (Test is ticked on approval) |
| `src/lib/flow/`, `agents/[id]/flow/` | The call flow as a phase-based script guide: pure edit operations, problems, store; `phases.ts` groups the workflow into phases and `guide.ts` turns problems into plain-words to-dos (`script-guide.tsx`, `call-flow.tsx`) |
| `src/lib/capabilities.ts`       | "What it can and cannot do" on the review page, from the spec |
| `src/server/integrations/`, `(app)/integrations/`, `agents/[id]/tools/` | Integrations: encrypted secrets (`secrets.ts`), the guarded endpoint caller (`http.ts`), CRUD and tool runs; their pages |
| `src/server/runtime/`, `src/app/api/runtime/`, `agents/[id]/test/` | The voice runtime's side: session tokens, the runtime API (spec, knowledge search, tools), and the test console |
| `src/server/scenarios/`, `agents/[id]/test/scenario-tests.tsx` | Scenario tests: the runtime plays each test scenario, the dashboard judges and stores the run (`scenario_runs`) |
| `src/lib/voice-settings.ts`, `agents/[id]/voice/`, `src/server/voice/` | Voice and languages: what each voice supports, the settings page, the server-side sample (`/api/voice-preview`) |
| `scripts/test-session.mts`      | A throwaway signed-in test user for browser checks on localhost (`--delete` cleans up) |
| `src/app/api/auth/[...all]/`    | Better Auth: Google OAuth, session, sign-out                                           |
| `src/proxy.ts`                  | First gate: no session cookie → sign-in. Everything is private unless listed there     |
| `src/server/auth.ts`            | Better Auth config (Google, organizations, sessions, account deletion)                 |
| `src/server/tenancy.ts`         | `requireOrg()` (who and which organization, from the session) and `withOrg()` (RLS)    |
| `src/db/schema/`                | Drizzle tables; `auth.ts` is generated by Better Auth's CLI; tenant tables use `org-scope.ts` |
| `src/app/globals.css`           | Design tokens: the only place colours and radii are defined                            |
| `src/components/`, `ui/`        | App shell and shared pieces; `ui/` is shadcn/ui (add with `npx shadcn@latest add <name>`) |

## Creating an agent

A new agent is one AI call, made in the background after you click Generate Agent (the host must allow background work for at least 10 minutes; a run that stops early shows as failed after about 11 minutes, with Try again). There is no repair call and no automatic retry. Run `npm test` for the tests: they use a simulated AI and never call a paid API. Migrations `0031` and `0032` add `creation_sessions`. Deploy the voice runtime before the dashboard, because older runtimes reject the agent spec's `prompt` field.

## If every page returns 500

- **`headers.hasOwnProperty is not a function`:** npm scripts are running the wrong Node. They put every parent folder's
  `node_modules/.bin` on the PATH, so an `npm i node` anywhere above the repo wins. `npm exec --call "node --version"`
  (from `apps/web`) must print v24.
- **A config or CSS error that persists after the fix:** delete `.next/dev` (Turbopack's cache) and restart.

## Conventions

- **Tenant data:** every tenant table has `organization_id` (`organizationId()`), the `orgIsolation()` policy, and a
  migration line `ALTER TABLE … FORCE ROW LEVEL SECURITY`. Read and write it only inside
  `withOrg(scope.organizationId, tx => …)` with the scope from `requireOrg()`. A test fails if a table misses RLS.
- **Tests never call real APIs** (they spend real credits): `src/test/setup.ts` makes any request to an outside host
  fail, so a test that needs a provider stubs `fetch` with a reply of the right shape (see `model.test.ts`). The
  knowledge worker's tests do the same (`tests/conftest.py`).
- **Every page and server action checks the session itself** (`requireOrg()`); `proxy.ts` is only a fast first gate.
- **Session reads in pages** (`headers()`) are dynamic: with Cache Components, render them inside `<Suspense>`.
- **Colours:** use the token-mapped Tailwind names (`bg-background`, `text-muted-foreground`, `bg-primary`). The brand
  accent is `bg-primary`; shadcn's `bg-accent` is a hover fill.
- **Links that look like buttons:** `<ButtonLink>`, not `buttonVariants()` on a `<Link>` (the classes need merging).
