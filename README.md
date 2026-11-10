# Voice agent platform

A multi-tenant SaaS where businesses describe a voice agent, an AI designs its call flow, and they edit, test, approve
and run it. Spec: [SPEC-platform.md](SPEC-platform.md). Plan and tasks: [tasks/plan.md](tasks/plan.md),
[tasks/todo.md](tasks/todo.md). Rebuild in progress: see the task list for what works today.

| Path | What it is | Run it |
|---|---|---|
| [`apps/web`](apps/web) | Dashboard and API (Next.js, SQLite) | `npm install` once at the root, then `npm run dev -w @voice/web`: http://localhost:3000 |
| [`services/voice`](services/voice) | Voice runtime (Python, Pipecat) | `cd services/voice`, then `uv run python -m voice.bot -t webrtc`: http://localhost:7860/client |
| [`packages/agent-config`](packages/agent-config) | The agent config contract (zod, mirrored by pydantic in the voice service) | `npm test -w @voice/agent-config` |
| [`packages/voice-catalog`](packages/voice-catalog) | Sarvam voice ids, shared by the dashboard and the voice service | |

Keys and settings live in one `.env` at the repo root (copy [`.env.example`](.env.example)); both apps read it. To talk to
an agent made in the dashboard, set `AGENT_ID` to the id in its URL (`/agents/<id>`) and keep the dashboard running.
