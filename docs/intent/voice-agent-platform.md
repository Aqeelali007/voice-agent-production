# Intent: AI Voice Agent Platform — v1

Confirmed by the founder on 2026-11-09 (interview-me, Define phase).

## Outcome
Self-serve multi-tenant web platform where a business builds its own AI voice agent:

1. Name the agent.
2. Pick a cloned voice (consent on record) or a stock voice.
3. The setup AI asks what the agent's job is: lead calling, booking, or support.
4. The business uploads docs, policies and leads.
5. The setup AI generates the prompt, knowledge base, call flow and guardrails.
6. The agent runs **outbound campaigns** and handles **inbound calls** on real phone numbers.
7. During calls the agent does **live lookups and updates** (availability checks, bookings) via Google Sheets and CRMs.
8. Results sync to:
   - Google Sheets (two-way)
   - Excel (.xlsx upload and download)
   - Native CRMs: Zoho, HubSpot, Salesforce, LeadSquared, Freshsales
   - Any other CRM via webhooks, a REST API, or Zapier / Make / n8n

## User
Owners and staff of Indian local businesses (restaurants, clinics, shops, local services). Not technical.

## Why now
Cloned voices and sub-second streaming speech are now good enough to replace manual telecalling and call handling. A person manages about 20 calls a day; one agent line manages about 100.

## Success (v1)
- A business goes from signup to a live campaign or inbound line with no help from the founders.
- Calls sound natural; first audio arrives in under 1000 ms.
- Answers are grounded in the uploaded docs.
- Results land in the business's sheet or CRM.
- One line handles 100+ calls a day.

## Constraints
- Team of 2. The founder builds the core first; both optimize later.
- No budget or deadline constraints.
- India only. Languages: Telugu, Hindi, Indian English.
- The agent discloses it is an AI only when asked, and never denies it.
- Every cloned voice has a consent record.
- Outbound calls are DND-scrubbed and follow TRAI telemarketing rules (TCCCPR).
- DPDP Act: voice and lead data are personal data.

## Out of scope (v1)
- Direct database connections (MySQL / Postgres).
- Technical support for software companies.
- Markets outside India.
- Live Excel sync (OneDrive), planned for v1.1.
- Advanced analytics.
- Billing beyond the basics.

## Open risk
The legal position of "disclose only when asked" in India has not been verified. Get legal review before the first paying customer.
