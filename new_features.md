I have development tasks to complete.

Before executing my requirements:
- Act as the Fable 5.2 orchestrator.
- Delegate implementation to my configured Opus 5.5 subagents.
- Use the existing Addy Osmani Agent Skills.
- Delegate testing, debugging and code review to the appropriate agents.
- Do not implement substantial code yourself.
- Verify all completed work before accepting it.

I will provide my actual development requirements below. First analyze them, prepare an execution plan and then delegate implementation.

# MASTER IMPLEMENTATION PROMPT — PRODUCTION-GRADE AI VOICE AGENT PLATFORM

You are acting as a Principal AI Engineer, Voice Systems Architect, Senior Full-Stack Engineer and Product Engineer.

Your task is to inspect, improve and extend the existing AI voice-agent application into a production-grade, multilingual conversational AI calling platform.

This is an existing application. Do not build a separate application, replace the architecture unnecessarily, or rewrite working modules without justification.

The implementation must follow the existing Fable + Opus multi-agent architecture and workflow. Inspect the existing agent configurations, project instructions, task delegation rules and architectural documentation before assigning work. Use the established architecture rather than inventing a parallel agent system.

Your responsibility is to understand the existing implementation, identify the correct integration points, implement the requested functionality, test it and verify that existing features continue working.

---

# PART 0 — MANDATORY CODEBASE AUDIT

Before modifying anything:

1. Inspect the complete project structure.
2. Identify the frontend, backend, database, real-time audio pipeline and telephony integration.
3. Identify the current ASR, VAD, turn detector, LLM, TTS and audio playback implementations.
4. Understand how calls are initiated, maintained, interrupted and terminated.
5. Inspect the existing conversation-state implementation.
6. Inspect the existing agent setup wizard and call-flow editor.
7. Inspect the current analytics implementation and database schema.
8. Identify all language configuration sources and how they propagate through the application.
9. Inspect existing tests, logging, error handling and deployment configuration.
10. Identify functionality that already exists so it is enhanced rather than duplicated.

Produce an internal architecture map identifying:

- Existing components and their responsibilities.
- Current audio and conversation data flow.
- Existing API contracts.
- Relevant database tables and relationships.
- Existing state-management mechanisms.
- Existing bugs and architectural bottlenecks.
- Modules that will need modification.
- Modules that can be reused.

Do not assume the technology stack or provider capabilities. Inspect the actual implementation and documentation.

Do not replace working TTS, ASR, telephony or LLM providers merely to satisfy a feature request.

If a provider does not support a requested capability natively, implement a provider-independent application-level solution or document the limitation.

After the audit, create an implementation plan with dependencies and execute it. Do not stop after providing a plan.

---

# PART 1 — ADVANCED CONVERSATIONAL SPEECH AND TTS EXPERIENCE

The objective is to make the AI sound like a natural human conversational partner rather than a system that reads generated responses.

Do not treat TTS as merely converting text into audio. Build an intelligent speech-delivery controller that determines how, when and in what manner responses are spoken.

## 1.1 Intelligent backchanneling

Implement contextual backchannel acknowledgements.

Examples:

English:
- "Mm-hmm."
- "Right."
- "I see."
- "Okay."

Telugu:
- "హ్మ్."
- "అలాగే."
- "సరే."
- "అవునండి."

Hindi:
- "जी।"
- "अच्छा।"
- "ठीक है।"

Required behaviour:

1. Monitor the customer's speech activity using the existing VAD and streaming ASR pipeline.
2. When the customer has been speaking continuously for more than approximately 3 seconds and the current utterance is still active, consider generating a short acknowledgement.
3. Select the acknowledgement based on the currently detected conversation language.
4. Use the conversational context to select an appropriate acknowledgement.
5. Prefer natural phrase boundaries or short gaps within the customer's ongoing turn.
6. Never interrupt important customer speech unnecessarily.
7. If no safe opportunity exists, skip the acknowledgement.
8. Avoid playing acknowledgements when the customer is silent, when the audio is primarily noise, or when the customer's speech is unclear.
9. Do not use affirmative acknowledgements that could imply agreement with an unverified statement.

Backchanneling should be configurable.

Suggested controls:
- Enable/disable backchanneling.
- Minimum speech duration, default 3 seconds.
- Acknowledgement frequency.
- Preferred acknowledgement style.
- Language-specific phrase library.

Prevent repetitive acknowledgements. Implement cooldowns and contextual variation. Do not play "okay" repeatedly during one conversation.

Important audio-engineering requirements:

- Do not create a second competing audio stream that corrupts the caller's speech.
- Use appropriate playback ducking where supported.
- Prevent outgoing acknowledgement audio from being transcribed as customer speech.
- Use echo cancellation or audio-reference suppression where applicable.
- Support cancellation of backchannel audio if the caller changes their speaking pattern or the call is interrupted.

For low-latency acknowledgements, investigate pre-generating and caching short acknowledgement clips for each supported voice and language. Ensure cached clips use the correct voice and audio format.

Do not assume every TTS provider supports immediate interruption or overlapping synthesis. Implement fallbacks according to provider capabilities.

## 1.2 Contextual acknowledgement before responses

The agent should occasionally acknowledge what the customer said before providing its actual answer.

Example:

Customer:
"I'm looking for a property in Hyderabad, but my budget is limited."

Natural response:
"Right, I understand. We can look at some options within your budget."

However, not every answer should begin with an acknowledgement.

Rules:

- Acknowledgements should be based on context, not a fixed template.
- Treat one acknowledgement every 2–3 assistant turns as a soft frequency guideline, not a requirement.
- Never force acknowledgements into every response.
- Avoid generic repetition.
- Acknowledge meaningful information, corrections, preferences, concerns and emotional context.
- Skip acknowledgement when an immediate direct answer is more natural.
- Do not acknowledge in ways that falsely imply agreement or confirmation.

Make acknowledgement selection part of the conversation response-planning logic.

Maintain a record of recent acknowledgements to prevent repetitive phrasing.

## 1.3 Intelligent barge-in response

Implement a proper interruption experience.

Scenario:

The AI is explaining something. The customer interrupts and starts speaking.

Required behaviour:

1. Detect the customer's speech while the AI is speaking.
2. Stop current TTS playback immediately.
3. Cancel ongoing TTS generation where the provider supports cancellation.
4. Discard queued or buffered audio belonging to the interrupted response.
5. Stop generating the obsolete response where possible.
6. Listen to the customer's complete interruption.
7. Update conversation context and process the new input.

Do not speak over the customer.

After a barge-in, handle the transition back to the conversation:

- If the customer is still speaking, remain silent and listen.
- If the customer's turn ends and a post-turn silence greater than 300 ms is observed, the agent may produce a very short acknowledgement of approximately 2–3 spoken words when conversationally appropriate.
- Select this acknowledgement in the customer's current language.
- If a response is already ready and can be delivered naturally without an acknowledgement, skip it.
- Never add an acknowledgement that delays a time-sensitive or direct answer unnecessarily.

Examples:

English:
"Sure, go ahead."

Telugu:
"అవునండి, చెప్పండి."

Hindi:
"जी, बताइए।"

Treat 300 ms as an initial configurable threshold, not proof that an utterance has ended. Use VAD, endpointing and transcript stability together to avoid false turn endings.

Ensure that stale TTS chunks from an interrupted response cannot play after the customer has started speaking.

## 1.4 Dynamic response length

Do not make every AI response the same length.

The agent must select an appropriate response length based on the conversation.

Examples:

- Simple confirmation: one or two words.
- Direct question: one concise sentence.
- Product explanation: two or three sentences.
- Complex customer concern: enough detail to resolve the issue.
- Customer in a hurry: concise response.
- Customer asks for details: provide more explanation.

The conversation model should consider:

- Customer's question.
- Conversation history.
- Customer engagement.
- Complexity of the answer.
- Whether further clarification is required.
- Whether the customer has indicated urgency.

Avoid long monologues, redundant explanations and repeated information.

Do not artificially limit every response to a fixed word count.

## 1.5 Natural hesitations and discourse markers

Allow occasional natural conversational expressions such as:

- "Well..."
- "Actually..."
- "అంటే..."
- "ఆ..."
- "अच्छा..."
- "मतलब..."

Rules:

- Use them sparingly.
- Use only when they fit the conversational context.
- Never inject random fillers.
- Do not generate artificial stuttering.
- Do not make the agent appear uncertain when providing verified information.
- Do not use hesitations to disguise an API delay.

## 1.6 Matching the caller's conversational energy

Make the agent adapt its delivery to the caller's conversational style.

Estimate appropriate observable features such as:

- Speaking pace.
- Average response duration.
- Conversational formality.
- Turn-taking rhythm.
- Speech energy.
- Urgency expressed through the conversation.

Use these signals to adjust TTS parameters where supported:

- Speaking speed.
- Voice delivery.
- Pitch, within safe and natural limits.
- Response length.
- Pause duration.
- Degree of conversational formality.

Examples:

A fast-speaking customer should generally receive concise, appropriately paced responses.

A customer speaking slowly and asking detailed questions should receive more measured explanations.

A customer who is upset should receive calm, patient and non-defensive responses.

Important:
Do not imitate shouting, anger, distress or unusual speech patterns. When a customer is agitated, de-escalate rather than mirror their emotional intensity.

Use smoothed measurements rather than changing TTS pace after every sentence.

## 1.7 Separate speech instructions from spoken text

Never mix internal annotations with actual spoken content.

For example, this:

[Warm and friendly tone]
నమస్కారం అండి!

must not accidentally result in the TTS reading "Warm and friendly tone" aloud.

Maintain separate representations:

- Spoken text.
- Delivery instructions.
- Language.
- Voice.
- Pace.
- Pause information.
- Optional expressive controls.

Only send structured emotion or delivery instructions to providers that document support for them.

If a provider does not support expressive controls, use supported parameters and natural-language response generation instead.

## 1.8 Voice personality and pronunciation configuration

Create a configurable voice-personality system.

Support:
- Male/female voice selection where available.
- Supported language and regional accent.
- Formality.
- Speaking pace.
- Personality description.
- Preferred honorifics.
- Pronunciation dictionary.
- Voice consistency.
- Provider-specific voice settings.

Allow businesses to save voice configurations separately from agent prompts.

---

# PART 2 — INTELLIGENT AGENT SETUP WIZARD

Redesign the agent creation experience so a non-technical business owner can configure a sophisticated voice agent without writing complex prompts.

The setup process must be conversational and guided.

## 2.1 Step 1: Describe the desired agent

When the user selects Create New Agent:

Show:

- A text area asking what kind of agent they want.
- Prebuilt agent templates organized by industry.
- A short explanation of what each template does.

Example templates:

- Real Estate Sales Agent.
- Customer Support Agent.
- Commercial Gas Enquiry Agent.
- Appointment Booking Agent.
- Education Admissions Agent.
- Restaurant Reservation Agent.
- Lead Qualification Agent.
- Payment Reminder Agent.

When a user selects a template, automatically populate the prompt and default configuration.

The user must be able to edit the generated prompt.

The custom prompt and template selection should both be supported.

## 2.2 Step 2: AI-assisted requirement discovery

When the user clicks Next, the Dashboard AI should analyze the desired agent and identify the missing information needed to configure it correctly.

Do not immediately generate a generic agent.

Ask the user the necessary questions in a conversational manner.

Potential configuration fields:

- Agent name.
- Business name.
- Industry.
- Purpose of calls.
- Services and products.
- Pricing and important business information.
- Operating hours and timezone.
- Supported languages.
- Preferred voice.
- Target customer type.
- Geographic coverage.
- Required customer information.
- Qualification criteria.
- Conversation objectives.
- FAQs and objection handling.
- Call outcome definitions.
- Follow-up rules.
- Human handoff availability.
- Human routing details.
- Data integrations.
- Call duration limits.
- Business-specific restrictions.

Only ask questions relevant to the agent.

Requirements:

1. Identify mandatory versus optional information.
2. Ask one clear question at a time.
3. Do not ask the user to repeat information already provided.
4. Explain why critical missing information is needed.
5. Accept partial configuration where possible.
6. Validate dates, timezones, prices and business rules.
7. Make collected information editable.
8. Do not invent business policies or pricing.
9. Do not publish an incomplete agent if critical information is missing.

Maintain a structured configuration object rather than relying solely on a long natural-language prompt.

## 2.3 Step 3: Agent configuration and preview

After requirement discovery:

- Generate the agent configuration.
- Generate the conversation flow.
- Configure supported languages and voice.
- Configure integrations and actions.
- Configure escalation and fallback rules.
- Display a summary of what the agent can and cannot do.

Provide a test environment so the user can try conversations before publishing.

The user must explicitly approve the final configuration.

## 2.4 Step 4: Two types of call flow

There are currently two important types of users:

1. Business owners who need a simple view.
2. Developers and advanced users who need a detailed technical flow.

Preserve the existing detailed call-flow button and its functionality.

Add a separate, simplified call-flow editor.

### Simple Call Flow

It should show only the main phases, such as:

1. Greeting.
2. Understand customer requirement.
3. Collect relevant information.
4. Answer questions.
5. Perform requested action.
6. Close the conversation.

Do not show the large number of technical blocks present in the existing detailed flow.

Each phase should be an editable block.

The user should be able to:

- Edit the phase instructions.
- Rename a phase.
- Reorder phases where logically allowed.
- Disable optional phases.
- Add simple conditions.
- Define what happens if a phase fails.

### Detailed Call Flow

Preserve the existing detailed call-flow editor for advanced users and developers.

Do not remove or regress it.

Where possible, both editors should operate on the same underlying workflow definition.

Changes made in the simple view must remain consistent with the detailed flow.

If a simple edit would materially affect complex logic, clearly explain that relationship rather than silently deleting detailed logic.

---

# PART 3 — LEARNING FROM CALL TRANSCRIPTS

Build an AI-powered Agent Improvement Center.

The platform should analyze completed calls and recommend improvements.

It must not independently modify a published agent without the business owner's approval.

## 3.1 Post-call analysis

When a call ends:

1. Retrieve the final transcript.
2. Retrieve relevant call metadata.
3. Identify the call outcome.
4. Evaluate the agent's performance.
5. Detect misunderstandings and missed opportunities.
6. Identify incorrect or incomplete responses.
7. Detect missing knowledge or FAQs.
8. Identify unnecessary questions and repetitive responses.
9. Identify language and pronunciation problems where evidence is available.
10. Identify failed or missing tool executions.

Generate recommendations such as:

- Improve the opening greeting.
- Add a missing FAQ.
- Change the order of qualification questions.
- Improve responses to a recurring objection.
- Correct a language-specific phrase.
- Add a missing business rule.
- Improve follow-up handling.
- Adjust the conversation flow.

## 3.2 Recommendation approval system

Display recommendations in the dashboard.

Each recommendation should include:

- What needs improvement.
- Why the system recommends the change.
- Evidence from relevant conversations.
- Number of calls in which the issue occurred.
- Estimated impact.
- Confidence level.
- Exact proposed prompt or flow modification.
- Potential risks.

Provide:

- Approve.
- Reject.
- Edit before approval.
- Snooze.
- View supporting conversations.

Only make modifications after explicit approval.

After approval:

1. Create a new agent configuration version.
2. Apply the approved changes.
3. Run available automated evaluation tests.
4. Make the new version publishable.
5. Preserve the old version for rollback.

Do not overfit agent behaviour to one unusual conversation.

Use repeated patterns and confidence thresholds before making broad recommendations.

Keep transcript analysis tenant-isolated and apply appropriate PII redaction and retention policies.

---

# PART 4 — INTELLIGENT CONTEXT-AWARE RESPONSES

Build an improved response-generation system that uses transcript confidence, conversation state and context to avoid generic responses.

## 4.1 Noise-aware clarification

Current undesirable behaviour:

Customer speaks in a noisy environment.

Some information is recognized correctly, but part of the sentence becomes unclear.

The AI responds:

"I didn't hear you. Can you repeat?"

This is too generic.

Desired behaviour:

Customer:
"My budget is around... [noise] ... seventy lakhs."

AI:
"Sorry, I caught the seventy-lakh budget. Could you just confirm that amount?"

Rules:

1. Use partial ASR transcripts and confidence information where available.
2. Identify which specific part of the sentence is unclear.
3. Preserve information that was recognized reliably.
4. Ask only for the missing portion.
5. Never guess missing prices, names, phone numbers or other important information.
6. If confidence information is unavailable, do not pretend that it is available.
7. Do not repeat information already confirmed by the customer.
8. If the entire statement is unintelligible, request repetition naturally.

Support Telugu, Hindi, English and code-switched conversations.

## 4.2 Intelligent conversation recovery

Detect:
- Incomplete sentences.
- Contradictory customer information.
- ASR uncertainty.
- Customer corrections.
- Misunderstood questions.
- Repeated failures to understand a customer.
- Changes in customer intent.

Use conversation state to recover rather than restarting the conversation.

---

# PART 5 — HUMAN HANDOFF

Introduce an optional human handoff capability.

Not every business has an employee available to take calls, so this feature must be configurable.

## 5.1 Dashboard settings

Add a Human Handoff section in agent configuration.

Controls:

- Enable / disable human handoff.
- Human department or team.
- Transfer destination.
- Available operating hours.
- Maximum queue wait time.
- Fallback action.
- Whether callback scheduling is allowed.

## 5.2 When to offer a human

The agent should consider offering human assistance when:

- The customer explicitly requests a human.
- The customer repeatedly expresses dissatisfaction.
- The customer requires negotiation or manual approval.
- The agent cannot reliably resolve the issue.
- Repeated ASR or tool failures prevent resolution.
- The conversation involves a business-defined escalation scenario.

Do not offer a human transfer if the business has not configured one.

If a human is unavailable, offer an approved alternative such as callback scheduling.

## 5.3 Transfer execution

When a customer agrees:

1. Stop TTS.
2. Create a structured handoff summary.
3. Initiate the transfer through the telephony provider.
4. Notify the receiving agent with the summary and transcript.
5. Confirm transfer only after the telephony provider reports success.
6. If transfer fails, explain the situation and offer the configured fallback.

The dashboard must allow business owners to enable or disable this capability without modifying prompts.

---

# PART 6 — FIX THE EXISTING LANGUAGE SWITCHING BUGS

These are existing defects and must be fixed before considering this feature complete.

Current behaviour:

- User changes the language.
- TTS or the frontend may reflect the selected language.
- STT continues using the original/default language.
- On subsequent turns or reconnection, STT may revert to the default language.

Investigate the actual root cause.

Do not simply change a displayed language label.

## Required behaviour

Whenever the user explicitly changes the conversation language:

1. Update the frontend language state.
2. Persist the selected language in the active agent/call configuration as appropriate.
3. Update the backend session configuration.
4. Update ASR language configuration.
5. Update TTS language configuration.
6. Update language-specific acknowledgement selection.
7. Update any language-sensitive normalization or pronunciation logic.
8. Preserve conversation state and existing customer information.

Inspect whether the current ASR provider supports dynamic language changes within an active streaming session.

If it does:
- Update its supported language configuration correctly.

If it does not:
- Safely close and recreate the ASR session or switch to a supported multilingual recognition mode.
- Preserve call identity, conversation state and pending transcript information.
- Prevent audio loss during the transition.

Do not silently reset to the primary language.

Distinguish between:

- Business-configured primary language.
- User-selected current language.
- Automatically detected customer language.
- TTS output language.

These are different fields.

For multilingual mode, allow natural language switching where the provider supports it.

If automatic language detection is unreliable, preserve the user's explicit language selection.

Add regression tests for:

- Telugu → English.
- English → Telugu.
- Hindi → English.
- English → Hindi.
- Language changes after several conversation turns.
- Language changes during streaming.
- Language persistence after reconnecting.
- Language-specific TTS and acknowledgement selection.

The STT transcript must accurately reflect the language the customer actually speaks.

---

# PART 7 — CALL DURATION LIMIT

Introduce an optional maximum call-duration setting.

Place it in agent or campaign configuration.

Requirements:

- Enable / disable time limit.
- Configurable maximum call duration.
- Display the configured limit.
- Enforce the limit on the server, not only in the browser.
- Maintain a per-call timer.
- Show a configurable warning before termination.
- Gracefully inform the customer before ending where possible.
- End the call using the telephony provider's API.
- Store the termination reason in call metadata.
- Prevent duplicate termination events.

Example:

If the business configures a 5-minute maximum:

- At 4 minutes, optionally inform the customer that the call is approaching its limit.
- At 5 minutes, end the call gracefully.

Ensure that the limit still works if the browser closes, the WebSocket reconnects, or the backend worker changes.

The call must not continue indefinitely because of a frontend timer failure.

---

# PART 8 — REDESIGN THE ANALYTICS PAGE

The current analytics page should become significantly more visual and easier for non-technical business owners to understand.

The objective is that someone should understand the performance of their AI agents within a few seconds.

Avoid overwhelming users with tables and technical statistics.

## 8.1 Primary KPI cards

Display:

- Total calls.
- Connected calls.
- Qualified leads.
- Successful outcomes.
- Conversion rate.
- Average call duration.
- Total calling cost.
- Cost per qualified lead.

## 8.2 Graphical analytics

Use appropriate visualizations:

1. Calls over time — line chart.
2. Call outcomes — donut or pie chart.
3. Call duration distribution — histogram or bar chart.
4. Language distribution — bar chart.
5. Conversion by campaign — bar chart.
6. Lead qualification funnel — funnel or sequential chart.
7. Calling costs over time — line chart.
8. Calls by hour/day — heatmap where supported.
9. Agent performance comparison — bar chart.

## 8.3 Filters

Provide:

- Date range.
- Agent.
- Campaign.
- Language.
- Call outcome.
- Business location, where relevant.

Allow drill-down from a chart into the underlying calls.

## 8.4 Technical analytics

Provide a separate technical section for advanced users:

- ASR latency.
- LLM time to first token.
- TTS time to first audio.
- Total time to first response.
- P50 and P95 latency.
- VAD and endpointing statistics.
- Barge-in frequency.
- ASR failure rate.
- TTS failure rate.
- Tool execution success rate.
- Telephony failures.

Use real data from persisted call records and observability events.

Never show fabricated sample values as production analytics.

Provide empty states when no data exists.

---

# PART 9 — ADDITIONAL FEATURES THAT WOULD IMPROVE THE PRODUCT

Evaluate and implement these where they fit the current architecture. Do not compromise the primary requirements or introduce unnecessary complexity.

## 9.1 Agent Testing Studio

Create an environment where businesses can test their agents before deployment.

Include simulated customer personalities:

- Interested customer.
- Confused customer.
- Busy customer.
- Angry customer.
- Negotiator.
- Customer who changes their requirements.
- Frequent interrupter.
- Multilingual/code-switching customer.

Test:
- Conversation flow.
- Language switching.
- State updates.
- TTS quality.
- Interruption handling.
- Tool execution.
- Handoff behaviour.
- Guardrail compliance.

Display a report identifying failures and improvement suggestions.

## 9.2 Automatic call-quality evaluation

After each call, generate an evaluation based on:

- Objective completion.
- Requirement collection.
- Response accuracy.
- Language quality.
- Naturalness.
- Policy adherence.
- Tool execution.
- Customer resolution.
- Unnecessary repetition.
- Whether promised follow-ups were completed.

Do not use one arbitrary LLM-generated score as the sole measure of quality.

Use defined rubrics, structured evidence, deterministic checks where possible and clearly labelled model-based evaluations.

## 9.3 Commitment and follow-up tracker

Whenever an agent promises something, create a structured commitment.

Examples:
- Send a quotation.
- Send information on WhatsApp.
- Schedule a callback.
- Arrange an appointment.
- Notify a salesperson.

Track:

- Commitment type.
- Expected completion time.
- Execution status.
- Failure reason.
- Retry eligibility.
- Responsible business user.

The AI must never report that a follow-up was completed without backend confirmation.

## 9.4 Customer memory

Where permitted, allow the AI agent to remember previous conversations with the same customer.

Use this to avoid asking the same questions repeatedly.

Store:
- Confirmed customer preferences.
- Previous enquiries.
- Last call outcome.
- Open commitments.
- Required follow-ups.

Maintain tenant isolation and data deletion/retention controls.

## 9.5 Provider resilience

Introduce a provider-independent adapter system for ASR and TTS.

Where possible:
- Detect provider failures.
- Apply bounded retries.
- Switch to a compatible fallback.
- Record provider health.
- Measure latency and error rates.
- Prevent retry loops.

Do not assume fallback voices support identical language, voice, emotion or streaming parameters.

## 9.6 Smart campaign scheduling

Offer configurable:
- Calling hours.
- Retry rules.
- Maximum attempts per customer.
- Cooldown between attempts.
- Callback schedules.
- DND and opt-out suppression.
- Campaign-level duration limits.
- Daily calling limits.

All campaign behaviour must follow applicable Indian telecom requirements and the business's authorized calling purpose.

---

# PART 10 — ARCHITECTURAL REQUIREMENTS

Implement these features without coupling the entire application to one specific provider or LLM.

Maintain clear separation between:

- Conversation Agent.
- Conversation State Manager.
- Action Executor.
- TTS Service.
- ASR Service.
- VAD and Turn Detection.
- Speech Delivery Controller.
- Audio Pipeline.
- Telephony Service.
- Agent Setup Service.
- Agent Improvement Service.
- Human Handoff Service.
- Analytics and Evaluation Service.

Important rules:

1. LLMs propose state changes; backend services validate and persist them.
2. LLMs request actions; the Action Executor validates authorization and executes them.
3. TTS output must be cancellable during barge-in.
4. Call state must survive transient WebSocket disconnects.
5. Each tenant's data must be isolated.
6. Per-call audio and turn state must not leak into another call.
7. Use structured schemas for LLM output.
8. Maintain traceability between customer statements, state updates and tool executions.
9. Implement idempotency for actions.
10. Keep provider-specific parameters inside their respective adapters.
11. Keep user-facing UI simple and technical configurations in advanced settings.
12. Do not introduce additional LLM calls for every small operation if deterministic code or the existing LLM response can handle it reliably.

## Real-time speech performance

Pay particular attention to latency.

Measure:
- Caller speech-end to endpoint confirmation.
- ASR finalization.
- LLM first-token latency.
- TTS first-audio latency.
- Total caller-stop-to-agent-audio latency.

Avoid unnecessary sequential calls.

Use streaming and parallel preparation where safe.

Backchannel generation must not block the primary conversation-processing pipeline.

Maintain proper cancellation tokens or equivalent per-call task control.

## Security and compliance

Add appropriate controls for:
- Tenant isolation.
- API credential protection.
- Call authorization.
- Customer privacy.
- Call recording permissions and disclosure.
- DND and customer opt-out.
- Authorized calling identities.
- Human escalation.
- Audit logs.
- Data retention and deletion.
- AI identity disclosure where applicable.

Never let an LLM override backend security controls.

---

# PART 11 — UI/UX EXPECTATIONS

The interface is designed for businesses, not only developers.

Follow these principles:

- Simple primary interface.
- Advanced controls hidden behind clearly labelled advanced settings.
- Short descriptions beside complicated settings.
- Clear agent setup progress.
- Editable agent configurations.
- Visual main-phase call flow.
- Preserve the existing advanced developer call flow.
- Graphical analytics.
- Clear call statuses.
- Visible failure reasons.
- Approve/reject controls for improvement recommendations.
- Clear loading, error and empty states.

Do not introduce unnecessary dashboards, popups or steps.

Maintain the existing application's visual design system unless there is a concrete usability problem.

Ensure responsive behaviour.

---

# PART 12 — IMPLEMENTATION AND TESTING STRATEGY

Implement in dependency-aware phases.

### Phase 1 — Audit and repair existing defects
- Language switching and STT synchronization.
- Persistent language selection.
- Existing call-flow view preservation.
- Barge-in and stale audio cleanup.

### Phase 2 — Speech intelligence
- Backchanneling.
- Contextual acknowledgement.
- Barge-in acknowledgement.
- Adaptive response length.
- Natural hesitations.
- Caller-energy matching.
- Speech delivery controls.

### Phase 3 — Agent setup experience
- Prompt entry.
- Industry templates.
- AI requirement discovery.
- Configuration generation.
- Simple editable call flow.
- Preserve advanced call flow.
- Agent preview and publishing.

### Phase 4 — Intelligence and automation
- Post-call transcript evaluation.
- Improvement recommendations.
- Approval workflow.
- Context-aware noise recovery.
- Commitment tracking.
- Customer memory.

### Phase 5 — Human operations
- Optional handoff configuration.
- Transfer and fallback handling.
- Call-duration limits.
- Reliable call termination.

### Phase 6 — Analytics and quality
- Graphical analytics dashboard.
- Technical observability.
- Call-quality evaluation.
- Agent Testing Studio.
- Campaign insights.

Do not attempt to implement every phase simultaneously if dependencies make that unsafe. Complete, test and integrate each phase before continuing.

---

# PART 13 — ACCEPTANCE TESTS

The implementation is not complete merely because the UI controls exist.

Verify actual end-to-end behaviour.

### Speech and TTS tests

- A customer speaking for more than three seconds receives a contextual backchannel only at a suitable opportunity.
- Short customer statements do not trigger unnecessary acknowledgements.
- Acknowledgements are appropriate to the active language.
- The agent does not repeat the same filler excessively.
- Direct answers do not always begin with "Okay".
- When a customer interrupts, current TTS stops and stale audio is discarded.
- No assistant speech plays while the caller is speaking, except intentionally controlled backchannels.
- A post-barge-in acknowledgement follows the configured 300 ms condition and is not mandatory.
- Simple questions receive concise responses.
- Complex questions receive sufficient explanation.
- Caller pace influences delivery without causing unnatural imitation.

### Language tests

- Telugu recognition remains Telugu when configured.
- An explicit Telugu-to-English switch updates active ASR.
- An English-to-Telugu switch updates active ASR.
- Hindi switching works correctly.
- Language settings survive reconnects.
- TTS voice and language follow the selected configuration.
- A failed language transition produces a visible and recoverable error rather than silently reverting.

### Setup tests

- Prompt can be entered manually.
- Industry templates populate the expected defaults.
- Dashboard AI asks relevant missing questions.
- Previously provided information is not requested again.
- Simple flow is editable.
- Advanced call flow still works.
- Both views remain consistent.
- Agent configuration is saved and restored correctly.

### Improvement tests

- Completed calls trigger analysis.
- Recommendations contain evidence.
- No published agent changes without user approval.
- Approved changes create a new configuration version.
- Rollback restores the previous version.

### Handoff tests

- Handoff can be disabled.
- Disabled handoff is never offered.
- Unavailable human routes trigger the configured fallback.
- Successful transfers are confirmed only after provider confirmation.
- Failed transfers do not produce false success messages.

### Duration and analytics tests

- Per-agent time limit is enforced by the backend.
- Warning notifications are delivered where configured.
- Call termination is idempotent.
- Analytics reflect actual database values.
- Date and campaign filters work.
- Charts drill down into correct call records.
- Empty datasets render correctly.

---

# PART 14 — FINAL DELIVERABLES

At the end of the implementation, provide:

1. Summary of the existing architecture discovered.
2. Features successfully implemented.
3. Existing bugs fixed.
4. New or modified database migrations.
5. API endpoints added or modified.
6. Files and modules changed.
7. Provider limitations discovered.
8. Tests executed and their actual results.
9. Features that remain incomplete and why.
10. Any architectural compromises made.
11. Performance and latency measurements where available.
12. Instructions for enabling and configuring new features.

Do not mark a feature as completed merely because its frontend control was added.

A feature is complete only when the backend behaviour, persistence, integration and tests are implemented.

Do not fabricate test results, benchmark measurements or provider capabilities.

# FINAL ENGINEERING PRINCIPLE

The goal is not to make the agent speak more frequently or produce longer, more impressive responses.

The goal is to make it:

- Understand the customer accurately.
- Speak naturally and appropriately.
- Listen without interrupting unnecessarily.
- Recover intelligently from imperfect audio.
- Remember relevant conversational context.
- Complete legitimate business tasks.
- Know when to involve a human.
- Improve through controlled, evidence-based feedback.
- Provide businesses with measurable operational value.

Build this as a cohesive, production-grade system using the architecture already present in the repository.

Start with the codebase audit, then implement and validate the phases. Do not replace working systems without a demonstrated technical reason.