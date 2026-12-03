# WhatsApp integration plan (draft, not yet approved)

Status: planning only. Meta facts (Graph version, error codes, rate tiers) are from memory and MUST be re-checked against official docs before implementing.

## Credentials (business-supplied, no OAuth)
- WhatsApp Business Cloud API (Meta Graph). Send: `POST https://graph.facebook.com/{GRAPH_VERSION}/{PHONE_NUMBER_ID}/messages`, Bearer token. `GRAPH_VERSION` is one constant. Success returns `messages[0].id` (wamid) = provider reference.
- Business supplies: permanent System User token (`whatsapp_business_messaging`, plus `whatsapp_business_management` for template lookup), Phone Number ID, WABA ID.
- Token sealed with existing `secrets.ts` (AES-256-GCM, bound to integration id) as new credential kind `static_token` (extend check constraint `integration_credentials_kind_known`, migration `0038_whatsapp.sql` (0037 is taken by integration_oauth_clients), do not apply to a real DB). Phone Number ID / WABA ID / display name go in `connectionSettings` and into `trustedConfiguration` in `execute.ts` (bound to the payload hash).
- Setup: manager-only server action validates via `GET /{phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`; creates the connected row; never echoes the token. Disconnect reuses `disconnectIntegration`.
- Catalog: provider `whatsapp_business`, category `Messaging`, authentication `api_token`, `requiredScopes: []`.

## Actions
- `send_template` (risk high, write, `caller_confirmation`, idempotency `application_key`). Input: `to` (E.164), `templateName`, `languageCode`, `bodyParams` (max 10 x 1024), optional `urlButtonParam`. Output `{kind:"whatsapp_message", messageId, to}`. Timeout/5xx after send = `outcomeUnknown`, never retried.
- `send_text` (same policy; `{to, text<=1024}`), only inside the 24h window. Optional; ship `send_template` first.
- `phoneNumberId` injected from settings and listed in `staticInputFields`; the LLM cannot override it.
- Out of scope: media, interactive messages, inbound messages, delivery webhooks, template creation.

## Policy
- Grant stores the allowed `templateName`/`languageCode`; the LLM supplies only `bodyParams`. Check template exists and is APPROVED (`GET /{waba}/message_templates`, cache ~5 min); reject placeholder-count mismatch before calling.
- 24h window cannot be tracked (no inbound webhook): surface provider error 131047 as `whatsapp_window_closed`, default guidance is templates.
- Opt-in: business ticks an attestation at setup (`connectionSettings.optInAttested`, audited); grants blocked without it. Never auto-send a detected commitment.
- App-side cap `maxPerHour` (default 100) counted from `integration_executions`.
- Error mapping: 130429/131056 retryable rate limit; 131026, 131049, 132000/132001, 190/401 non-retryable; 190 marks credential `invalid`.
- Success means "accepted by WhatsApp", never "delivered".

## Files (apps/web/src)
Add `server/integrations/providers/whatsapp-business.ts` (injectable fetch, 10 s timeout, 64 KB cap, Zod-parsed responses; follow `zoho-crm.ts`). Change `types.ts`, `catalog.ts`, `execute.ts` (provider union, targets, trustedConfiguration, providerReference, dispatch), `setup.ts` (`connectWhatsApp`, completeness), `agents/approval.ts`, `agents/tools.ts`, `db/schema/integrations.ts`, migration + journal entry (merge, don't overwrite), connect page (token form, consent, no OAuth button), docs.

## Tests (fake fetch + PGlite only)
Catalog defaults and schemas; request shape; error mapping; timeout/5xx unknown with no retry; oversized response; token never in errors/results; confirmation required; replay sends once; changed settings rejected by hash; revoked grant blocks; setup manager-only, consent required, failed verification creates no row; migration test.

## Tasks
1 types/catalog/migration; 2 provider module; 3 execute wiring; 4 setup + consent; 5 template allowlist in approval; 6 UI + authenticated browser check; 7 optional send_text; 8 docs.

## Sequencing
Start only after the bring-your-own-OAuth change lands (both touch `execute.ts`, `setup.ts`, the connect page).

## Amendment: Interakt, AiSensy, Custom (supersedes the single-provider layout above)
Researched from official docs by a planning agent; unverified items are listed at the end.

**Structure.** One provider id `whatsapp`, one action `send_template` `{to (E.164), templateName, languageCode, bodyParams[<=10], recipientName?}` -> `{kind:"whatsapp_message", messageId|null, to}`. The backend is `connectionSettings.backend` (`meta | interakt | aisensy | custom`), never model input. One `providers/whatsapp.ts` with an `ADAPTERS` map: `build(input, settings, secret) -> {url, headers, body}` and `parse(status, body) -> {messageId, error}`. All sends go through `callEndpoint` (SSRF block, 64 KB cap, 10 s timeout, no redirects). Credential kind `static_token` (migration 0038) holds the key/token for every backend. Policy for all: risk high, write, `caller_confirmation`, `application_key` idempotency, grant pins templateName/languageCode, timeout/5xx = outcomeUnknown (no retry), opt-in attestation, `maxPerHour` cap, "accepted" never "delivered".

**Interakt.** `POST https://api.interakt.ai/v1/public/message/`, header `Authorization: Basic <API key>` (key used as-is; not on Starter plan). Body: `countryCode`, `phoneNumber`, `type:"Template"`, `template:{name, languageCode, bodyValues[]}`. Success 201 `{result:true,id}`; 429 retryable with `Retry-After`; session text outside 24h returns 400. Needs the number split into country code + local number.

**AiSensy.** `POST https://backend.aisensy.com/campaign/t1/api/v2`; `apiKey` is in the JSON BODY. Body: `apiKey, campaignName (=template), destination, userName, templateParams[]`. The business must pre-create an API campaign set Live. 200 = success but no message id (messageId null) and error format undocumented. Adapter must scrub `apiKey` from every error/log/result (test it).

**Custom WhatsApp (restricted).** https-only URL (no `user:pass@`, no private IPs via callEndpoint), auth `bearer | header | body key path`, JSON body template with whole-string placeholders `{{to}} {{templateName}} {{languageCode}} {{params}} {{secret}}` substituted structurally (parse JSON at setup, walk the tree; never splice strings). 2xx = success; messageId null unless `messageIdPath` set. Businesses with other needs can still use Custom API.

**Not verified:** Interakt webhook events, 401/5xx bodies, whether `template.name` is the code name; AiSensy response body, rate limits, `location` field, error codes (one wiki page read); all Meta facts.
