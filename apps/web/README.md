# Dashboard

The admin dashboard: create agents, pick their voices, and talk to them. Next.js (App Router), Tailwind 4 +
shadcn/ui, SQLite via Drizzle. Part of the npm workspace at the repo root.

## Run

```
npm install            # from the repo root, once
npm run dev            # http://localhost:3000 (applies DB migrations first)
npm test               # vitest
npm run typecheck && npm run lint && npm run build
npm run format         # prettier
npm run db:generate    # after changing src/db/schema/: writes a SQL migration to drizzle/
```

## Where things are

| Path                              | What                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------- |
| `src/app/agents/`                 | Agents: list, new, edit (`agent-form.tsx`), and the `saveAgent` server action                |
| `src/app/api/agents/[id]/config/` | `GET` the agent's config: what the voice service runs (`AGENT_ID`)                           |
| `src/app/globals.css`             | Design tokens: the only place colours and radii are defined                                  |
| `src/server/`                     | Data access and validation (the agent config contract is `packages/agent-config`)            |
| `src/components/`                 | App shell (sidebar, page header) and shared pieces: `ButtonLink`, `FormField`, `FormSection` |
| `src/components/ui/`              | shadcn/ui components (generated; add more with `npx shadcn@latest add <name>`)               |
| `src/db/`                         | Drizzle schema and client; migrations in `drizzle/`, data in `app.sqlite` (git-ignored)      |

## Conventions

- **Colours:** use the token-mapped Tailwind names (`bg-background`, `text-muted-foreground`, `bg-primary`). The brand
  accent is `bg-primary`; shadcn's `bg-accent` is a hover fill.
- **Links that look like buttons:** `<ButtonLink>`, not `buttonVariants()` on a `<Link>` (the classes need merging).
- **Reading SQLite in a page:** better-sqlite3 is synchronous, so with Cache Components call `await connection()`
  before the query and render the component inside `<Suspense>`; otherwise the query runs once at build time.
  See `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/connection.md`.
- **Node 20:** better-sqlite3 is pinned to 12.9.0, the last release with prebuilt Node 20 Windows binaries (newer
  ones would need Visual Studio to compile). On Node 22+, unpin it.
