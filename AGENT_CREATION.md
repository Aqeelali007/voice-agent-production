# Final Adjustments to the Existing AI Agent Creation Workflow

Implement the following changes to the previously specified AI-powered agent creation workflow.

## 1. Strictly preserve the existing design

**Do not make any design changes.**

This is a workflow and functionality update, not a UI redesign.

- Preserve the current application's UI design.
- Preserve existing layouts, component structures, spacing, colors, typography, borders, animations and styling.
- Reuse existing components wherever possible.
- Do not introduce a new design system.
- Do not redesign the dashboard or agent creation interface.
- Do not make unrelated changes to other application screens.

Only modify the functionality, state management, AI orchestration and sequence of the existing agent creation experience.

## 2. Updated three-step workflow

### STEP 1 — Initial prompt

The user enters a description of the business and the AI agent they want.

When the user clicks Generate Agent:

- Send the prompt to the Dashboard AI.
- Analyze the business requirements.
- Identify missing business-specific information.
- Generate zero to five essential clarification questions.

**Important: Do not display the generated workflow or agent blueprint yet.**

The questions must appear before the workflow is shown to the user.

The AI must not generate questions about language, voice, accent, TTS, STT or model preferences. Those are configured separately through manual agent settings.

### STEP 2 — Business clarification questions

Display the generated questions before displaying the agent workflow.

Show questions using the application's existing components and styling.

Display questions in a simple sequential question flow.

For example:

**Question 1 of 3**

Which gas products does your business supply?

- LPG
- Oxygen
- Nitrogen
- Argon
- Other

Provide the following navigation controls:

- **Previous:** Return to the previous question. On the first question, return to the initial prompt step.
- **Skip:** Skip the current question and move to the next one.
- **Next:** Save the current answer and move to the next question.
- **Review Agent:** On the final question, proceed to the agent review stage.

Navigation requirements:

1. Support both selectable options and text inputs.
2. Preserve selected answers when navigating backwards and forwards.
3. Allow users to change previously selected answers.
4. Show question progress, such as Question 2 of 4.
5. Do not force users to answer skipped questions.
6. Persist answers and skipped-question states.
7. Do not create a separate page for every question; retain the existing application's workflow experience.
8. Use the existing button styles and interaction patterns.

The Skip action must not cause the AI to invent business information. Unanswered business details should remain unspecified or use explicitly safe defaults.

The questions must remain strictly related to the customer's business operations, products, services, policies, order processes, customer handling, business rules and responsibilities.

**Zero-question case:** If the initial prompt already contains all the necessary information, bypass this entire step and proceed directly to Step 3.

### STEP 3 — Generate and review the agent

Only after the user completes or skips the clarification questions should the Dashboard AI finalize and display the agent blueprint.

Incorporate:
- Original user prompt.
- Answers to clarification questions.
- Skipped-question information.
- Uploaded business documents, if available.
- Existing business requirements.

Now display the generated agent workflow and blueprint.

The blueprint must include the relevant business objectives, responsibilities, customer scenarios, call flow, information collection, business rules, integrations and escalation conditions.

Display the complete generated agent-specific runtime LLM system prompt.

**The complete prompt must be editable.**

Requirements:
- Show the full prompt, not a summary.
- Preserve all prompt sections.
- Allow users to edit the entire content.
- Support long prompts.
- Show save status.
- Support restoring the AI-generated version.
- Preserve user modifications when other blueprint sections are updated.
- Ensure the exact saved prompt is the prompt used by the actual voice-agent runtime during real calls.

Do not create a separate read-only prompt preview.

The agent workflow and runtime prompt must be displayed together in this final review stage.

Provide the existing Create Agent action.

When clicked:
1. Validate the final configuration.
2. Save the edited runtime prompt.
3. Create the agent using the existing agent-creation service.
4. Store the initial configuration version.
5. Create the agent in draft/offline status.
6. Navigate to its dashboard.

Do not automatically deploy or activate the agent.

## 3. AI orchestration sequence

Implement the backend sequence accordingly.

**First AI request:**

Input:
- Initial user prompt.
- Uploaded business document references, if any.

Output:
- Analyzed business requirements.
- Zero to five business-specific clarification questions.
- Builder session ID.

Do not expose the agent workflow to the user at this stage.

**Second AI request:**

Triggered after the user finishes or skips the questions.

Input:
- Original prompt.
- Initial business analysis.
- User answers.
- Skipped questions.
- Uploaded document context.

Output:
- Final agent blueprint.
- Visual workflow data.
- Complete runtime LLM prompt.
- Final structured agent configuration.

Then allow the user to review and edit before creation.

Avoid unnecessary additional AI calls. Reuse already generated analysis and context where appropriate.

## 4. Final acceptance criteria

The implementation is complete only when:

- Existing visual design remains unchanged.
- The initial prompt is submitted directly to Dashboard AI.
- No chat redirection occurs.
- Business questions are displayed before the workflow.
- A maximum of five questions is enforced.
- Questions never concern voice or language configuration.
- Previous, Skip and Next navigation work correctly.
- Answers persist during navigation and refresh.
- Zero-question cases bypass the question stage.
- The workflow is shown only after the question stage.
- The entire runtime LLM prompt is visible and editable.
- The actual voice-call runtime uses the saved edited prompt.
- The agent can be created from the final review screen.
- The complete user journey contains no more than three steps.

## 5. Implementation instruction

Inspect the existing codebase and the previously implemented workflow before making changes.

Do not rebuild the interface from scratch.

Modify the existing workflow's state transitions and AI orchestration to implement this order:

**Initial Prompt → Business Questions → Workflow + Editable Runtime Prompt → Create Agent.**

The final result must preserve the existing design while providing the corrected customer journey.