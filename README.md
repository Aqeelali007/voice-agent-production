# Voice agent platform

A multi-tenant SaaS where businesses describe a voice agent, an AI designs its call flow, and they edit, test, approve
and run it. Spec: [SPEC-platform.md](SPEC-platform.md). Plan and tasks: [tasks/plan.md](tasks/plan.md),
[tasks/todo.md](tasks/todo.md). Rebuild in progress: see the task list for what works today.

| Path | What it is | Run it |
|---|---|---|
| [`apps/web`](apps/web) | Control plane: web app and API (Next.js, Postgres, Better Auth) | `docker compose up -d`, `npm install` once at the root, then `npm run dev -w @voice/web`: http://localhost:3000 |
| [`services/voice`](services/voice) | Runtime plane: live calls running an agent's spec (Python, Pipecat Flows) | `cd services/voice`, then `uv run python -m voice.bot -t webrtc`; test an agent from its Test page in the dashboard |
| [`services/knowledge`](services/knowledge) | Reads uploaded documents: text, OCR, search passages, facts (Python) | `cd services/knowledge`, then `uv run python -m knowledge` |
| [`packages/agent-config`](packages/agent-config) | The agent spec contract (zod, mirrored by pydantic in the runtime) and workflow validation | `npm test -w @voice/agent-config` |
| [`packages/voice-catalog`](packages/voice-catalog) | Sarvam voice ids, shared by the dashboard and the runtime | |
| [`infra/`](infra) | Local Postgres setup used by `docker-compose.yml` | |

Keys and settings live in one `.env` at the repo root (copy [`.env.example`](.env.example)); both apps read it.

Phone calls (Vobiz): once per database, as the superuser, let incoming calls be routed (see SPEC-platform.md,
"Deploying the phone line"): `docker compose exec -T db psql -U postgres -d voice_agents -f - < infra/postgres/route-phone-number.sql`
