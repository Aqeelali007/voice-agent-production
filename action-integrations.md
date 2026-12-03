# Build a First-Class Integration Marketplace and Agent Tool Execution System

## Project context

We are building a production-ready, multi-tenant AI Voice Agent SaaS.

The existing application already contains an integration framework and a functioning voice-agent runtime. This task is to extend the existing implementation into a comprehensive, customer-friendly integration marketplace.

**Do not rebuild existing integration infrastructure. Inspect it, understand it, and extend it.**

### Existing technology stack

- Next.js 16 App Router.
- React 19 and TypeScript.
- Tailwind CSS 4 and shadcn/ui.
- PostgreSQL with Drizzle ORM and pgvector.
- Better Auth with Google OAuth.
- Python voice runtime using Pipecat and Pipecat Flows.
- Zod schemas in TypeScript, mirrored by Pydantic in Python.
- Docker Compose deployment.

### Existing integration infrastructure

The following already exists:

- Integration endpoint creation and management.
- GET and POST endpoint execution.
- Query parameters and JSON request bodies.
- None, Bearer token and custom-header API-key authentication.
- Encrypted integration credentials using AES-256-GCM.
- Integration endpoints can be connected to agent tools.
- Agent tools can execute integrations during real calls.
- JSON input-schema validation.
- Credentials stay in the dashboard backend and are not exposed to the LLM/runtime.
- Private/internal IP blocking and DNS rebinding protection.
- Redirects are disabled.
- 10-second request timeout.
- 64 KB response limit.

Existing implementation files to inspect and reuse:

- `apps/web/src/server/integrations/integrations.ts`
- `apps/web/src/server/integrations/http.ts`
- `apps/web/src/app/(app)/integrations/integration-form.tsx`
- `apps/web/src/app/(app)/agents/[id]/(employee)/tools/page.tsx`
- `apps/web/src/server/runtime/session.ts`
- `apps/web/src/server/runtime/runtime.ts`
- `packages/agent-config/spec.ts`

The exact application structure may have additional related files. Search the repository before deciding where modifications belong.

### Important missing functionality

The existing system currently lacks:

- First-class provider connectors.
- A provider integration catalog.
- Provider-specific integration templates.
- OAuth connections for customer business integrations.
- Detailed guided setup instructions.
- Action-level trigger configuration.
- A customer-friendly integration testing experience.
- A complete connection-to-agent capability assignment workflow.
- Integration recommendations based on agent requirements.

Examples of desired future connectors include Google Calendar, Google Sheets, WhatsApp Business, HubSpot, Zoho, LeadSquared, Shopify, Petpooja, Tally, MSG91 and Shiprocket.

These are integration candidates, not proof that their connectors currently exist.

---

# 1. Non-negotiable implementation principles

1. Extend the existing generic integration framework rather than replace it.
2. Preserve the existing custom API integration functionality.
3. Add native provider connectors through reusable provider-specific adapters.
4. Do not create a second independent agent tool execution framework.
5. Keep all external API communication inside the application backend.
6. Never expose provider credentials to the LLM.
7. Never allow the LLM or Python voice runtime to directly call external provider APIs.
8. Connect enabled integration actions to the correct agent and runtime configuration.
9. Respect existing tenant isolation, PostgreSQL RLS and workspace permissions.
10. Respect existing draft, approval, immutable version and deployment lifecycle.
11. Preserve the current visual design system.
12. Do not make unrelated changes to the application.

The goal is to create an integration experience that is easy for non-technical business customers while retaining the security and reliability of a production application.

---

# 2. Integration marketplace — tile-based catalog

Extend the existing Integrations page.

Display every available integration as an individual tile using the application's existing components and design language.

Do not redesign the application's overall UI.

Each tile should display:

- Provider logo or icon.
- Integration name.
- Short description.
- Category.
- Connection status.
- Number of available actions.
- Whether the integration is assigned to any agents.
- Appropriate action such as Connect, Configure, Manage or Reconnect.

### Categories

Organize integrations into useful categories:

- CRM and Lead Management.
- Calendar and Scheduling.
- Communication.
- Messaging and Notifications.
- Customer Support.
- Orders and Inventory.
- Payments and Billing.
- E-commerce.
- Business Management.
- Accounting.
- Logistics and Delivery.
- Databases and Storage.
- Analytics and Reporting.
- Custom API.

Provide:

- Search.
- Category filters.
- Connected integrations filter.
- Connection status filter.
- Recently used integrations.
- Clear empty states.
- Integration recommendations.

The catalog must be data-driven.

Do not hardcode all available providers and capabilities inside frontend components.

Maintain a centralized integration catalog that describes available providers, their supported actions, authentication requirements, setup instructions and metadata.

### Integration availability states

Distinguish between:

- Available to connect.
- Not connected.
- Connecting.
- Connected.
- Configuration required.
- Validation failed.
- Reconnection required.
- Connected but not assigned to an agent.
- Assigned to an agent.
- Enabled for an agent.
- Disabled for an agent.
- Coming soon, when genuinely not implemented.

Never display an integration as operational simply because its tile exists.

---

# 3. IMPORTANT: Separate platform integrations from customer business integrations

The application already uses several providers internally.

Do not accidentally expose these as customer business integrations.

Examples:

| Existing service | Current role | Required treatment |
|---|---|---|
| Google OAuth | Application sign-in | Keep separate from customer Google Calendar/Sheets OAuth |
| Vobiz | Platform telephony | Keep under phone-number and telephony management |
| Razorpay | SaaS credit purchases | Do not treat as customer payment actions |
| Sarvam | Voice AI and platform AI services | Keep under runtime/provider configuration |
| Anthropic | Builder and AI analysis | Keep under internal AI configuration |
| Sonex / Soniox / ElevenLabs | STT providers | Keep under speech configuration |
| Cartesia | Voice provider | Keep under voice configuration |
| Ollama | Knowledge/embedding infrastructure | Keep internal |

Creating a customer integration must use its own supported authorization and credential flow.

For example, signing into the SaaS with Google must not automatically imply that the customer has authorized Google Calendar or Google Sheets access.

---

# 4. Open an integration tile — detailed configuration

When the customer opens a tile, show a complete detail and configuration view.

Use the existing page, modal, drawer or component patterns where appropriate.

Do not create an unnecessary new design system.

Organize each integration into logical sections.

## A. Overview

Explain:

- What the service does.
- What business problems it solves.
- How a voice agent can use it.
- Supported capabilities.
- Supported actions.
- Required account type.
- Required permissions.
- Authentication method.

Show realistic use cases.

Example: Google Calendar.

"Connect Google Calendar to let your AI receptionist check availability, book appointments, retrieve bookings and reschedule or cancel appointments."

Supported actions could include:

- Check availability.
- Create appointment.
- Retrieve appointment.
- Reschedule appointment.
- Cancel appointment.

Only show actions actually supported by the implemented provider adapter.

## B. Setup instructions

Every provider needs its own guided setup instructions.

Do not show generic authentication instructions for all services.

Explain:

1. What the customer needs before connecting.
2. Whether an external provider account is required.
3. Where the customer obtains API credentials, if applicable.
4. How OAuth authorization works.
5. What permissions the application requests.
6. What information must be configured.
7. How the customer completes the connection.
8. How to test the connection.
9. How to resolve common errors.
10. How to disconnect or reconnect later.

Use official provider documentation to verify API endpoints, OAuth scopes, authentication and capabilities.

Do not invent provider documentation URLs, APIs, OAuth scopes or supported operations.

Provide contextual links to official documentation when useful.

## C. Authentication

Extend the existing credential system.

Reuse its encrypted storage and credential-management mechanisms.

Support authentication appropriate to each provider:

- OAuth 2.0.
- API keys.
- Bearer tokens.
- Custom headers.
- Basic authentication only when necessary.
- Other provider-supported mechanisms.

For OAuth integrations:

- Implement a separate customer consent flow.
- Validate OAuth state.
- Implement PKCE where supported.
- Request minimum required scopes.
- Handle authorization callbacks securely.
- Encrypt refresh and access tokens at rest.
- Refresh tokens when supported.
- Detect revoked authorization.
- Provide reconnect functionality.
- Handle expired or invalid credentials.

Never reuse the application's Google sign-in token as a customer Google Calendar integration token.

For API-key integrations:

- Explain where to obtain the key.
- Validate credentials where possible.
- Never return saved secrets to the frontend.
- Allow safe credential replacement and rotation.

Reuse the existing AES-256-GCM credential encryption infrastructure. Do not introduce duplicate secret storage or weaken its security.

---

# 5. Integration actions — make the agent's capabilities explicit

Every integration should expose its supported actions.

This is where customers configure what the voice agent is actually allowed to do.

For each action, display:

- Action name.
- Plain-language description.
- What business task it performs.
- When the agent should trigger it.
- Required input fields.
- Input data sources.
- Output and expected result.
- Whether caller confirmation is required.
- What to say after successful execution.
- What to do when execution fails.
- Whether human approval is necessary.
- Whether the action can create irreversible side effects.

Example:

## Google Calendar

### Action: Check availability

**What it does:**

Checks whether a requested date and time are available.

**When the agent should use it:**

When a caller asks to schedule an appointment and the required date, time and appointment context have been collected.

**Required information:**

- Calendar.
- Requested date.
- Requested time.
- Time zone.
- Appointment duration.

**Expected result:**

- Available.
- Unavailable.
- Alternative time slots.
- Error.

**Agent behaviour:**

If available, offer the slot. If unavailable, suggest suitable alternatives.

### Action: Create appointment

**When to trigger:**

Only after the caller chooses a time slot and explicitly confirms the appointment details.

**Required information:**

- Customer name.
- Customer contact details where required.
- Appointment date.
- Appointment time.
- Duration.
- Calendar identifier.
- Description.

**Agent behaviour:**

Only confirm successful booking after the backend receives and validates a successful provider response.

### Action: Cancel appointment

**When to trigger:**

When the caller requests cancellation and the correct appointment has been identified.

**Safety requirement:**

Require explicit confirmation before execution.

These examples illustrate the expected detail. Implement provider-specific action descriptions based on actual APIs and business semantics.

---

# 6. Action trigger and permission configuration

Each action should have an understandable configuration.

Use the existing agent configuration and tool-binding system rather than introducing a duplicate tool registry.

Allow customers to configure:

### Trigger policy

- AI may invoke when appropriate.
- Invoke only for defined business conditions.
- Disabled.

### Confirmation policy

- No additional confirmation for safe read-only actions.
- Explicit caller confirmation required.
- Human approval required.

The default policy must depend on the action's actual risk.

Examples:

| Action | Recommended policy |
|---|---|
| Search customer | AI may invoke when needed |
| Check availability | AI may invoke when needed |
| Retrieve order status | AI may invoke when needed |
| Create lead | Based on customer consent and configuration |
| Create appointment | Caller confirms details first |
| Send WhatsApp message | Confirm recipient and message intent |
| Cancel appointment | Explicit confirmation |
| Delete CRM record | Disabled by default or human approval |
| Charge customer | Explicit, secure payment flow and confirmation |

Do not allow model interpretation alone to authorize sensitive or irreversible operations.

The backend must enforce the selected policy. Prompt instructions alone are insufficient.

---

# 7. Input requirements and data mapping

Every action must define a validated input schema.

For each input field, show:

- Field name.
- Explanation.
- Required/optional status.
- Expected format.
- Available data sources.
- Whether the agent should ask the caller.
- Whether a default is permitted.

Supported data sources should include:

- Collected conversation variables.
- Caller information.
- Business configuration.
- Knowledge base facts.
- Customer records obtained from other enabled integrations.
- Results of earlier integration actions.
- Static values configured by the business owner.

Example:

| Required input | Source |
|---|---|
| Customer name | Conversation |
| Customer phone | Caller information, after validation |
| Appointment date | Conversation |
| Appointment time | Conversation |
| Duration | Business configuration |
| Calendar ID | Integration configuration |

Provide an easy field-mapping interface.

Use existing agent field-collection and workflow structures wherever possible.

The runtime must never invent missing inputs.

When required information is missing, the agent must ask the caller for it before requesting execution.

Validate structured inputs on the backend, including:

- Dates and times.
- Time zones.
- Email addresses.
- Phone numbers.
- Currency and amounts.
- Resource IDs.
- Required enumerated values.

Support action chaining by allowing the output of one validated action to become an input to another.

---

# 8. Connect integrations to individual agents

This must reuse the current agent tool assignment mechanism.

There are three distinct levels:

**Level 1: Workspace connection**

The customer connects an external service to their workspace.

**Level 2: Agent assignment**

The customer selects which agents may use the connected service.

**Level 3: Action enablement**

The customer chooses exactly which actions each agent can perform.

Example:

A customer connects Google Calendar.

They assign the connection to their Appointment Receptionist agent.

They enable:

- Check availability.
- Create appointment.
- Retrieve appointment.

They leave cancellation disabled.

Only those selected actions must become available to that agent.

Do not automatically expose every connected service to every agent.

Where supported, allow multiple provider accounts to be connected to the same workspace and let customers choose which connection an agent uses.

## Enablement workflow

When an action is enabled:

1. Confirm the provider connection is active.
2. Validate its credentials.
3. Check required scopes.
4. Check required provider settings.
5. Validate the action input schema.
6. Check required field mappings.
7. Validate confirmation and permission policies.
8. Attach the action to the correct agent through the existing tool assignment system.
9. Update the agent's draft configuration.
10. Validate the agent configuration.
11. Submit through the existing approval and deployment lifecycle when necessary.

Do not bypass the existing immutable-version system.

Changes to an active agent should follow the existing draft and approval process.

However, disconnected/revoked credentials and explicitly disabled permissions must be checked immediately before execution, so an already-issued action cannot bypass a security revocation.

When disabled:

- Prevent new action executions.
- Remove the action from future tool availability.
- Preserve connection credentials unless the customer disconnects the integration.
- Retain execution history.

---

# 9. CRITICAL: Backend-managed integration API execution

The AI agent must never directly communicate with an external provider API.

This requirement applies to every integration, including native OAuth connectors and custom API integrations.

## Existing architecture to extend

The application already has:

- An integration endpoint model.
- Agent tools connected to integrations.
- Runtime integration execution.
- Encrypted credentials.
- Input-schema validation.

Keep this implementation and extend it where needed.

Do not implement a second independent tool execution engine.

## Required execution flow

Caller speaks to the voice agent.

The Pipecat runtime passes the conversation context to the runtime LLM.

The LLM determines that an integration action is required.

The LLM returns a structured tool call.

Example:

{
  "tool": "calendar_check_availability",
  "arguments": {
    "date": "2026-12-05",
    "time": "15:00",
    "duration_minutes": 30,
    "timezone": "Asia/Kolkata"
  }
}

This is only an action request.

The LLM must not:
- Construct external HTTP requests.
- Supply provider API keys.
- Supply OAuth tokens.
- Select arbitrary provider URLs.
- Execute arbitrary code.
- Access integration credentials.

### Backend execution sequence

LLM tool call
→ Existing runtime tool dispatcher
→ Authenticated internal backend execution request, if required by the current implementation
→ Backend tenant and agent validation
→ Permission verification
→ Action schema validation
→ Secure credential retrieval
→ Provider adapter
→ External provider API
→ Provider response validation
→ Normalized execution result
→ Voice runtime
→ LLM
→ Response to caller

Determine whether the existing Python runtime currently executes integration HTTP calls itself or invokes the Next.js backend.

If any external API call currently occurs in the Python runtime, refactor that execution to the backend.

The Python voice runtime may request execution from an authenticated internal backend endpoint, but it must not possess provider API credentials or make direct external integration requests.

## Internal backend execution authorization

Reuse the existing signed runtime session mechanism.

The existing runtime session is scoped to workspace, agent and version.

Extend it only as necessary to authorize integration tool execution.

Validate:

- Signed session token.
- Expiry.
- Workspace association.
- Agent association.
- Approved agent version.
- Call/session association.
- Enabled integration connection.
- Enabled action.
- Required permissions.

Do not trust workspace IDs, agent IDs or connection IDs supplied by the LLM.

Derive tenant and agent identity from the authenticated session and trusted saved configuration.

Do not pass internal session tokens or provider credentials into the LLM context.

## Provider adapter architecture

Add provider-specific adapters behind the existing backend integration service.

For example:

- GoogleCalendarAdapter.
- GoogleSheetsAdapter.
- HubSpotAdapter.
- ZohoAdapter.
- WhatsAppBusinessAdapter.

These are examples of adapters to implement when their providers and API capabilities have been verified.

Each adapter should execute only the operations defined by its trusted action catalog.

The adapter should support the appropriate functionality:

- Authenticate/refresh credentials.
- Validate connections.
- Execute supported actions.
- Process provider responses.
- Handle provider-specific errors.
- Normalize results.
- Implement rate-limit handling.
- Support pagination where necessary.
- Respect idempotency requirements.

Do not allow arbitrary model-generated HTTP methods, paths, headers or request bodies to reach the provider.

The LLM should request a logical action, not construct an API request.

Use the existing generic HTTP client and its security controls for custom integrations.

Preserve:
- Private/internal IP protection.
- DNS rebinding protection.
- Redirect restrictions.
- Timeouts.
- Response-size limits.
- Secret masking.
- Input validation.

Any changes to these protections must be justified and security-tested.

---

# 10. Runtime tool availability and AI instructions

When an agent has an integration action enabled, the action should automatically become available to its runtime LLM.

Build tool definitions from the trusted saved agent configuration.

Each definition should include:

- Logical tool name.
- Plain-language description.
- Business trigger conditions.
- Required arguments.
- Input schema.
- Expected outputs.
- Confirmation policy.
- Important restrictions.

The runtime must expose only tools enabled for that particular agent's active approved version.

Do not expose all workspace integrations to the LLM.

When an integration action completes, return a normalized, concise result.

The agent must understand whether the action:

- Succeeded.
- Failed.
- Is pending.
- Requires confirmation.
- Requires human approval.

The LLM must never fabricate the outcome.

Examples:

- Never confirm an appointment until the provider confirms booking.
- Never claim an order was placed without a verified success result.
- Never claim a WhatsApp message was sent before receiving a successful sending result.
- Never claim that a payment succeeded without a verified payment status.

Keep the runtime prompt focused on business behaviour.

Do not append entire API documentation or provider credentials to the agent prompt.

Generate integration instructions from the enabled action configuration.

---

# 11. Integration testing and simulation

Build on the existing integration endpoint testing functionality.

Provide two separate levels of testing.

## A. Connection testing

Test:

- Authentication.
- Credential validity.
- Required permissions.
- Account connectivity.
- Provider-specific account details.

Show understandable success or failure messages.

## B. Action testing

Allow customers to test a selected action.

Show:

- Required inputs.
- Input mapping.
- Execution status.
- Sanitized request details.
- Normalized response.
- Error details.
- Execution time.

Use the provider's sandbox/test environment when supported.

For destructive or irreversible operations, do not execute a real operation simply because the customer clicks Test.

Use dry-run functionality or explicit live-test confirmation, depending on provider capability.

## C. Agent conversation simulation

This feature is especially important.

Allow the customer to test the complete conversation with the assigned integration.

Example:

Caller: "I want to book an appointment tomorrow at 3 PM."

Display a trace of:

1. The intent detected by the agent.
2. The action selected.
3. Information already collected.
4. Missing information requested.
5. Confirmation requirement.
6. Structured tool arguments.
7. Backend execution status.
8. Provider response.
9. Final response given to the caller.

Clearly indicate whether the operation was simulated or actually executed.

Reuse the existing browser voice/text test environment and live tool events where possible.

---

# 12. Customer-friendly improvements

Implement these features to reduce setup complexity.

## A. Guided integration checklist

For each integration, show:

- Account connected.
- Authentication validated.
- Required permissions granted.
- Provider configuration completed.
- Actions selected.
- Inputs mapped.
- Connection tested.
- Agent assigned.
- Agent action test passed.

Show exactly what remains incomplete.

## B. Recommendations based on agent requirements

Use the existing AI agent builder and blueprint to recommend relevant integrations.

Examples:

Appointment receptionist:
- Google Calendar.

Sales agent:
- CRM.

Customer support agent:
- Helpdesk.

Order-taking agent:
- Order management system.

Payment collection agent:
- Appropriate payment integration.

Recommendations must be based on actual business requirements.

Do not automatically connect services or enable actions.

## C. Integration dependency detection

If the agent's call flow requires an action that cannot currently be performed, identify the dependency.

Example:

Agent workflow:
"Book an appointment."

Missing dependency:
"No calendar integration is connected."

Show a clear explanation and direct access to the relevant integration tile.

Do not let the agent appear ready for deployment when its required integration capabilities are unavailable.

## D. Multiple connections

Support multiple external accounts for the same provider when the API permits it.

Examples:

- Multiple calendars.
- Multiple CRM workspaces.
- Multiple store locations.
- Multiple business accounts.

Allow an agent to select the correct account.

## E. Credential and connection management

Provide:

- Reconnect.
- Replace credentials.
- Rotate API keys.
- Reauthorize OAuth.
- Disconnect.
- View account identity.
- View connection health.
- See permission or scope changes.

Never expose saved credentials.

## F. Usage and cost visibility

Track and show:

- Execution count.
- Success/failure count.
- Usage per integration.
- Usage per agent.
- Execution latency.
- Provider rate-limit errors.
- Provider charges where reliable data is available.

Do not invent or estimate actual provider billing amounts without a documented basis.

## G. Setup troubleshooting

Explain common problems in simple terms:

- Invalid API key.
- Expired authorization.
- Missing permission.
- Account disconnected.
- Rate limit exceeded.
- Invalid input.
- Provider unavailable.
- Resource not found.

Provide a practical resolution action whenever possible.

## H. Human approval and handoff

Support actions that require staff approval.

Examples:
- Cancelling high-value bookings.
- Deleting important customer records.
- Issuing refunds.
- Performing sensitive account modifications.

The runtime must not execute a pending action until the required approval is obtained.

Record who approved the action and when.

---

# 13. Reliability and operational safety

Extend the existing integration service to handle production conditions.

### Timeout and retry

- Configurable timeout by provider/action.
- Bounded retries.
- Exponential backoff where appropriate.
- Respect provider Retry-After instructions.
- Never blindly retry a non-idempotent operation.
- Use idempotency keys for operations that could create duplicates.
- Handle temporary provider outages.

### Asynchronous actions

Some providers require background processing or webhook confirmation.

Support:
- Asynchronous job IDs.
- Status polling.
- Signed provider callbacks.
- Pending states.
- Callback deduplication.
- Timeout handling.

Do not make the caller wait indefinitely for an external operation.

Use appropriate voice-friendly fallback messages.

### Rate limiting and circuit breakers

- Track per-provider and per-tenant limits.
- Prevent repeated failed API calls.
- Detect provider outages.
- Temporarily stop excessive requests when necessary.
- Restore operation automatically after recovery.

### Webhook security

For providers requiring incoming webhooks:

- Validate signatures.
- Validate timestamps.
- Protect against replay attacks.
- Deduplicate events.
- Resolve the correct tenant and integration.
- Reject malformed and unauthorized events.

Do not build a generic public webhook subscription system merely to implement the connector catalog. Add provider-specific callback handling as required.

---

# 14. Integration activity and audit trail

Provide a useful execution-history view.

Each execution should capture:

- Integration.
- Action.
- Agent.
- Workspace.
- Call ID.
- Execution timestamp.
- Duration.
- Status.
- Provider request identifier.
- Sanitized failure information.
- Retry information.
- Approval information, if applicable.

Statuses should include:

- Success.
- Failed.
- Pending.
- Rejected.
- Awaiting confirmation.
- Awaiting human approval.
- Timed out.
- Cancelled.

Reuse the application's existing calls, audit logs and event infrastructure wherever appropriate.

Never expose secrets or unrestricted raw payloads in normal customer-facing logs.

---

# 15. Database and schema changes

Inspect the existing Drizzle schema before creating or changing tables.

The implementation may require additional metadata and configuration for:

### Provider catalog

- Provider ID.
- Name.
- Category.
- Description.
- Logo/icon metadata.
- Authentication type.
- Setup documentation.
- Supported capabilities.
- Availability status.

### Workspace integration connections

- Workspace ID.
- Provider ID.
- Connection identifier.
- Encrypted credential reference.
- Authentication status.
- Granted permissions.
- Provider account identity.
- Created and updated timestamps.
- Last successful health check.

### Agent integration assignments

- Agent ID.
- Connection ID.
- Enabled actions.
- Agent action policies.
- Configuration version.
- Enabled/disabled state.

### Action definitions

- Action ID.
- Provider ID.
- Display name.
- Description.
- Input JSON schema.
- Output schema.
- Trigger guidance.
- Required permissions.
- Risk classification.
- Confirmation policy.
- Idempotency policy.

### Execution history

- Workspace.
- Agent.
- Call ID.
- Action ID.
- Status.
- Provider request reference.
- Execution duration.
- Sanitized diagnostics.
- Timestamp.

Reuse existing integration and tool tables wherever possible.

Do not create parallel tables or duplicate existing credential records.

Use tenant-scoped access and preserve PostgreSQL RLS.

---

# 16. Application lifecycle and existing agent versioning

The application already supports:

- Draft agent changes.
- Review and approval.
- Immutable approved versions.
- Runtime version snapshots.
- Activation/deactivation.
- Rollback and restore.

Respect this lifecycle completely.

When an integration is configured for an agent:

- Store the changes in the relevant draft configuration.
- Validate the updated agent configuration.
- Follow the application's existing approval process.
- Ensure deployment uses the correct approved version.
- Preserve the currently running approved version until the new version is approved and activated.

Security revocations, expired credentials and disabled actions must be enforced immediately at execution time, regardless of a previously issued tool definition.

Do not silently modify an approved agent version.

---

# 17. Important distinction: Post-call actions

The existing agent specification has `post_call_actions` fields and supports action types such as tool and webhook, but the audit indicates that a general execution engine for those types is not currently implemented.

Do not assume these fields already execute integrations.

For this task:

- Focus on real-time voice-agent tool execution through the existing integration/tool mechanism.
- Do not wire post-call actions into the real-time tool executor incorrectly.
- Keep post-call automation architecturally separate.
- If a post-call execution engine is needed, implement it as a separately validated subsystem rather than claiming the existing fields already work.

Also preserve the existing follow-up system. A detected commitment such as "I'll send you details on WhatsApp" must not automatically send a message unless a properly authorized and configured messaging action is explicitly executed.

---

# 18. Implementation phases

Work incrementally and verify functionality at each stage.

## Phase 1 — Audit and reuse

Inspect:

- Integration tables and schema.
- Existing provider endpoint model.
- Credential encryption.
- Integration form.
- Integration listing.
- Agent tool assignment.
- Agent configuration schema.
- TypeScript tool execution.
- Python Pipecat runtime tool execution.
- Signed runtime sessions.
- Agent approval and versioning.

Prepare a concise map of what already exists and what must be added.

Do not stop after preparing the map. Continue with implementation.

## Phase 2 — Catalog and connection framework

- Add the provider catalog.
- Add tile-based discovery using existing UI components.
- Retain the Custom API integration.
- Add connection metadata.
- Add provider-specific adapter registration.
- Add the required OAuth connection lifecycle.
- Reuse encrypted credential storage.

## Phase 3 — Provider connectors

Build real provider-specific connectors using verified official APIs.

Start with a small set of useful providers, using Google Calendar and Google Sheets as initial OAuth connector examples, followed by other providers that can be fully implemented and tested.

Do not create fake integrations or pretend unsupported APIs are functional.

Additional providers can be registered through the same catalog and adapter architecture.

## Phase 4 — Action configuration and agent assignment

- Display provider actions.
- Add trigger and confirmation policies.
- Add input schemas and field mapping.
- Connect actions to specific agents.
- Update agent tool configuration.
- Respect immutable versioning.

## Phase 5 — Runtime integration execution

- Verify the current runtime execution path.
- Ensure all external API requests execute in the backend.
- Add secure internal execution if necessary.
- Validate permissions on every call.
- Return normalized results to the runtime.
- Verify that credentials never reach the LLM.

## Phase 6 — Testing and monitoring

- Connection tests.
- Action tests.
- Agent conversation simulation.
- Execution history.
- Health checks.
- Error handling.
- Usage metrics.
- Security testing.

---

# 19. Acceptance criteria

The feature is complete only when:

1. Available integrations appear as functional tiles.
2. Existing Custom API endpoint integrations continue working.
3. Every tile opens provider-specific setup and configuration details.
4. Customer authentication is actually implemented.
5. OAuth connections are separate from application sign-in.
6. Provider actions are documented accurately.
7. Customers can understand when each action will trigger.
8. Customers can configure required confirmation policies.
9. Required action fields can be mapped to agent data.
10. Connections can be assigned to individual agents.
11. Only explicitly enabled actions become available at runtime.
12. The existing agent configuration and version lifecycle is respected.
13. The LLM cannot make direct provider API requests.
14. The Python voice runtime does not receive provider secrets.
15. All external API calls are made through the backend.
16. All execution requests are authorized and validated.
17. Provider failures are handled gracefully.
18. Customers can test connections and actions.
19. Customers can simulate real agent conversations with integrations.
20. Integration dependencies are detected before deployment.
21. Execution history and useful troubleshooting are available.
22. Existing Vobiz, Razorpay, Sarvam, Anthropic, STT and TTS functionality remains unaffected.
23. No existing agent management, testing, calling or deployment functionality is broken.

---

# 20. Final execution instructions

Do not start by creating a new integration application or rewriting the existing tool execution system.

First understand the exact code paths and reuse them.

Before completing the task, run:
- TypeScript type checking.
- Existing unit and integration tests.
- Database migration checks.
- Integration adapter tests.
- Credential security tests.
- Tenant-isolation tests.
- Runtime tool-execution tests.
- Agent version compatibility tests.

Test at least one complete OAuth-based connector and one API-key-based connector against real sandbox/test environments where available.

Also verify that existing generic GET/POST integration endpoints continue to work.

Do not claim an integration is fully implemented until actual authentication and an actual action execution have been tested.

Report clearly:
- Existing components reused.
- New components and services added.
- Database changes.
- Connectors fully implemented.
- Connectors still pending.
- Runtime execution changes.
- Security checks completed.
- Tests passed and tests still outstanding.

**Final architectural principle:**

The customer connects an external service to the workspace, assigns it to an agent, and enables specific actions. The LLM decides when to request an allowed action. The backend validates, authenticates and executes the external API request. The runtime receives the verified result, and the AI communicates it to the caller.

The existing integration system is the foundation. This task turns it into a first-class, secure and customer-friendly integration platform without duplicating the infrastructure already built.
---

# Implementation notes: automatic use, caller consent, retries

**Automatic use.** Every tool in the approved spec that is connected to an integration and not run by a
workflow `tool_execution`/`api_request` step is a callable function at every conversational step
(`voice/context.py` `assigned_tools`, `voice/flow.py` `_assigned_function`), for inbound and outbound calls alike.
A tool that a workflow step runs keeps that step's own function and is not exposed twice. The system prompt
lists the tools with their "When to use" guidance and tells the model never to claim success without
`ok`, and to be honest when an action fails.

**Caller consent (server-side).** For `confirmation_mode: caller_confirmation` tools, the runtime route
(`runTool`) never executes the first call: it returns `{ok:false, needs_confirmation:true, summary, proposal_id}`.
The proposal id is an HMAC (RUNTIME_SECRET) over (call id, tool, canonical input hash, expiry, 5 minutes), so it
needs no storage and cannot be moved to another call, tool or changed input. Only the voice worker's trusted code
keeps the id; the model sees only the summary and has no `caller_confirmed` field. The worker retries the SAME
input with `caller_confirmed:true` + id only after a NEW caller turn was heard since the proposal. The server runs
it only for a valid, unexpired id arriving on the runtime-authenticated route, and records
`{proposalId, at}` in the execution's `normalized_result.confirmation` (history can show "caller confirmed").
Single use follows from the idempotency key below: a replay returns the stored result. Limit: the handshake
proves a caller turn happened, not that it said yes; the model is told to ask for a clear yes.

**Retries.** The attempt key is `uuid5(call, tool + canonical input + n)`: the model repeating identical input
gets the stored result; different input gets a new key; `n` moves on only after a failure the server marks
retryable. "Same key, different input" is still rejected by the server.

**Catalog defaults (recommendation, not changed).** Calendar `create_event`, Sheets `append_lead`/`update_lead`
and Zoho `create_lead`/`update_lead` write business data from what the caller said, so they should become
`caller_confirmation`. Not changed here: approved specs store the policy and approval/claim reject a mismatch, so
existing approved agents would need re-saving and re-approval. Only WhatsApp `send_template` asks today.
