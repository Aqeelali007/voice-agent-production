# Capability Map: voice-agent-platform

Approved 2026-11-09. Source intent: [docs/intent/voice-agent-platform.md](docs/intent/voice-agent-platform.md).
Module ids are fixed for the life of the project. Each module gets its own spec, `SPEC-<module-id>.md`, stored in this folder.

| Module id | Responsibility | Depends on |
|---|---|---|
| `tenancy-auth` | Businesses (tenants), users, roles, login, per-tenant data isolation | — |
| `web-app` | Dashboard shell and navigation; each module adds its own screens | tenancy-auth |
| `knowledge` | Document upload, parsing, indexing, retrieval during calls | tenancy-auth |
| `voice-library` | Stock voices, voice cloning, consent records | tenancy-auth |
| `integrations` | Sheets, Excel, Zoho, HubSpot, Salesforce, LeadSquared, Freshsales, webhooks / REST / Zapier. Read and write leads; in-call lookup and booking actions | tenancy-auth |
| `voice-runtime` | Live call pipeline (VAD, STT, turn-taking, LLM, TTS, barge-in, tools, guardrails), under 1 s to first audio. Owns the **agent config** contract | knowledge, voice-library, integrations |
| `telephony` | Phone numbers, inbound routing, outbound dialing, Indian telephony provider | voice-runtime |
| `agent-builder` | Setup AI chat that turns a business's answers and files into an agent config | voice-runtime, knowledge, voice-library |
| `campaigns` | Lead lists, scheduling, concurrency, retries, DND scrubbing, calling hours | telephony, integrations |
| `call-records` | Transcripts, recordings, outcomes, summaries, CRM write-back | voice-runtime, integrations |

## Build order

**Since 2026-11-10 the build follows [SPEC-platform.md](SPEC-platform.md)** and its ten phases in [tasks/plan.md](tasks/plan.md), which cover every module above except `campaigns` and the native CRMs (after v1). The prototype (Step 0, [SPEC-prototype.md](SPEC-prototype.md)) built the first `voice-runtime` and is kept.

## Platform assumptions (approved with the map)

1. Web dashboard only; no mobile app.
2. Voice runtime in Python. Dashboard and API in TypeScript.
3. Postgres for durable data, Redis for live call state, object storage for files and recordings.
4. Hosted STT / LLM / TTS / cloning APIs first; self-hosting later. Check each provider's Telugu support against its docs.
5. Pipecat vs LiveKit Agents is decided in `SPEC-voice-runtime.md`, after checking their current docs.
6. Indian telephony provider (Exotel or Plivo); India-region cloud hosting, for DPDP.
7. All code lives in this folder. The 3D explorer stays in `agent architecture`.
