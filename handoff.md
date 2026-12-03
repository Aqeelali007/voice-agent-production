# Action integrations handoff

## Goal and scope

Build a simple customer workflow: open the Integrations page, choose a service,
connect it with the required details, and assign supported actions to a voice
agent. The application executes provider APIs through its own functions; the
LLM must not call providers directly. Keep the implementation as small as
possible and prioritize a working end-to-end flow over additional
infrastructure.

Release 1 includes Google Calendar (availability and event creation), Google
Sheets (lead append and update), Zoho CRM (lead create and update), and the
existing Custom API. WhatsApp, SMS, generic webhooks, multiple accounts per
provider/workspace, and post-call actions are not part of this approved release.
The user originally requested MAI Code 2 medium for implementation subagents,
and subsequently agreed to Sonnet 5.5 medium when asked.

Read [the specification](action-integrations.md), [the approved plan](tasks/action-integrations-plan.md),
and [the task ledger](tasks/action-integrations-todo.md). The ledger is not
fully current: it lists T11 as in progress and T12-T18 as pending.

## Worktree safety

The repository is heavily dirty, with many unrelated tracked changes and
untracked files, including untracked integration implementation and
migrations. Do not reset, restore, stash, clean, overwrite, or commit unrelated
work. Read the current file contents and status before editing. Do not apply a
migration to a production database without approval.

## Current state

- T01-T10 are marked complete in the ledger. Runtime, provider adapters,
  catalog, OAuth, and persistence already exist; reuse them.
- T11 has additional implementation not yet formally accepted: approved
  version/spec hash checks, live grant and connection/credential checks before
  dispatch, replay authorization, and trusted target binding for idempotency.
  Migration `apps/web/drizzle/0036_agent_action_grants_immutable.sql` enforces
  grant immutability and one-way revocation.
- The marketplace lists Calendar, Sheets, Zoho CRM, and Custom API. Existing
  Custom API rows remain visible. Native setup entry pages link to OAuth and
  list supported actions. T13 remains unaccepted in the ledger.
- **The end-to-end native integration flow is not complete.** In particular,
  OAuth alone does not populate required Calendar/Sheets targets. Agent action
  assignment stopped partway through: `apps/web/src/server/agents/tools.ts`
  contains new server-side selection and validation, with new tests in
  `apps/web/src/server/agents/tools.test.ts`. The UI selector, empty state,
  and page integration remain unfinished, so customers cannot select native
  actions yet. Inspect and review the partial changes before relying on them.
- For the partial assignment work, the new tests were run before implementation
  and two failed as expected; **no post-implementation test, typecheck, or lint
  run was performed** before stopping. It is not verified to compile.
- Prior combined verification passed 101 tests across six focused files and
  web typecheck; migration persistence separately passed 17 PGlite tests.
  Marketplace implementation reported eight focused tests and lint passing.
  These results predate any subsequent changes and do not prove the full flow.
- Browser access to `http://localhost:3000/integrations` redirected to sign-in.
  No authenticated browser verification or real OAuth/provider smoke test has
  been completed.

## Decisions to preserve

- Use the existing tool `input_schema` for caller inputs. Static provider
  targets belong in connection settings; do not introduce new AgentSpec
  mapping fields without an identified blocker.
- The agreed revocation contract is a fresh check immediately before provider
  dispatch. A request already in flight may finish if revocation occurs
  concurrently. Do not hold connection or credential locks across external
  calls: Google and Zoho token refresh use separate transactions and may
  deadlock. Grant revocation currently uses a grant-row lock.
- Preserve Custom API behavior, normal draft/approval/deploy lifecycle,
  tenant isolation, and idempotent write safeguards.

## Next implementation steps

1. **Finish and verify native action assignment (T15).** Review and test the
   partial server changes, then complete the agent tools page and tools form.
   Select only catalog-supported actions for the workspace connection; persist
   to the agent draft and use existing approval/deployment. Verify Custom API
   remains functional and draft changes do not silently change live versions.
2. **Finish provider setup (T14).** After OAuth, allow authorized workspace
   managers to enter and save the required Calendar target and Sheets
   spreadsheet, sheet, range and column mapping, using the existing
   `connectionSettings` contracts and validators. Review Zoho's required
   settings too. Do not display setup as complete until usable configuration
   exists. Give clear errors, connection/reconnection state, and supported
   action details. Implement disconnect and action testing where required by
   the approved ledger.
3. **Fix Zoho OAuth authorization.** An independent reviewer found that Zoho
   start/callback service paths accept any authenticated workspace member,
   unlike manager-restricted Google OAuth. Add server-side manager checks for
   both start and completion and focused negative tests. Check existing route
   behavior and avoid exposing credentials or raw provider errors.
4. **Complete T12 and T16.** Add sanitized integration execution references to
   the existing call flow and tenant-scoped per-integration execution history,
   according to the ledger. Never expose OAuth tokens, authorization headers,
   raw request bodies, or unrestricted provider responses.
5. **Verify and update the ledger (T11-T18).** Exercise the full path:
   marketplace → OAuth → target configuration → draft action assignment →
   approval/deployment → application-side dispatch. Run focused tests and
   typechecks, verify migrations in an isolated test database, and check
   Custom API compatibility. Perform authenticated browser checks and
   authorized Google/Zoho sandbox smoke tests when accounts are available.
   Record exact results and blockers; do not claim release completion without
   real provider evidence.

## Relevant files

- `apps/web/src/app/(app)/integrations/page.tsx` and
  `apps/web/src/app/(app)/integrations/connect/[provider]/page.tsx`
- `apps/web/src/app/(app)/agents/[id]/(employee)/tools/page.tsx`,
  `apps/web/src/app/(app)/agents/[id]/tools/tools-form.tsx`, and
  `apps/web/src/server/agents/tools.ts`
- `apps/web/src/server/integrations/execute.ts`,
  `apps/web/src/server/integrations/providers/`, and
  `apps/web/src/server/agents/approval.ts`
- `apps/web/src/app/api/integrations/google/` and
  `apps/web/src/app/api/integrations/zoho/`
- `apps/web/drizzle/0036_agent_action_grants_immutable.sql` and
  `apps/web/drizzle/meta/_journal.json`

## Google OAuth ownership (updated 2026-12-02)

Google Calendar and Sheets use the platform-owned OAuth client (`GOOGLE_INTEGRATION_CLIENT_ID/SECRET` in env, see
`apps/web/README.md` for operator setup); customers only click "Connect with Google". Zoho CRM still uses per-workspace
client credentials (`integration_oauth_clients`; its Google rows are unused). Gap: Calendar/Sheets scopes are sensitive, so
Google OAuth verification is required before public launch.
