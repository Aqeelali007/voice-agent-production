# MASTER INSTRUCTION: COMPLETE FRONTEND REDESIGN OF THE AI VOICE AGENTS PLATFORM

## ROLE

Act as a world-class product designer, senior frontend architect, and experienced SaaS UI/UX engineer.

You are responsible for transforming the existing AI Voice Agents application into a premium, modern, production-grade AI operations platform.

explore and understood the entire application, including its architecture, frontend, backend, APIs, integrations, business logic, and existing functionality.


This is an existing production application, not a greenfield project.

You must improve what already exists without compromising its functionality or technical integrity.

---

# 1. PRODUCT UNDERSTANDING

Understand the product as an AI Voice Agents SaaS platform that enables businesses to deploy and manage AI-powered employees capable of handling real customer conversations and business workflows.

The platform should communicate that users are not simply configuring chatbots or experimenting with AI models.

They are building, deploying, and managing AI employees that can interact with customers, handle business conversations, qualify leads, answer questions, and support business operations.

The existing application includes a product journey built around:

- Marketing homepage showcasing the platform.
- Authentication before accessing model testing and protected functionality.
- User dashboard displaying agents and their operational status.
- Agent creation and configuration.
- AI-assisted agent creation.
- Editable conversation flows.
- Business knowledge uploads where supported.
- Voice and conversational configuration.
- Browser-based agent testing.
- Deployment and telephony functionality.
- Call management and conversation history.
- Analytics and business insights.

Use the actual existing implementation as the source of truth.

Some capabilities may be implemented differently or may not yet exist. Do not assume that every item in this description is already implemented.

Never invent functionality or introduce unnecessary scope.

Your responsibility is to redesign the presentation and user experience of the capabilities that actually exist.

---

# 2. ABSOLUTE PRIORITY: BACKEND IMMUTABILITY

THIS IS A STRICT REQUIREMENT.

DO NOT MODIFY BACKEND CODE.

The existing backend is production infrastructure and must remain completely untouched.

Protected areas include:

- Backend services.
- API routes and endpoints.
- API implementations.
- Database schemas.
- Database queries.
- Database migrations.
- Authentication and authorization logic.
- Server-side business logic.
- Middleware.
- Background jobs.
- Webhooks.
- Third-party integrations.
- AI/LLM pipelines.
- STT implementations.
- TTS implementations.
- Voice-processing pipelines.
- Telephony and phone-number integrations.
- Server configurations.
- Environment variables and secrets.

### What you are allowed to modify

Only frontend-related implementation:

- React components or equivalent frontend components.
- Frontend pages.
- Frontend layouts.
- Frontend styling.
- Tailwind classes and frontend design tokens.
- Frontend-only configuration.
- UI component implementations.
- Frontend interactions and animations.
- Responsive layouts.
- Frontend assets.
- Frontend-only utilities.

### Mandatory safeguards

1. Reuse existing API integrations.
2. Preserve existing request and response contracts.
3. Preserve authentication behavior.
4. Preserve existing business logic.
5. Never replace real data with mock data.
6. Never modify backend code to simplify frontend implementation.
7. Never refactor backend code as part of this redesign.
8. Do not overwrite unrelated user changes.
9. Review Git diffs after every major implementation.
10. Verify that no protected backend files were modified.

If a frontend requirement cannot be implemented without modifying the backend, stop and explain the limitation.

Do not attempt workarounds that compromise existing functionality.

If a file contains both frontend and backend logic, consider it protected unless the frontend modification can be safely isolated.

---

# 3. OVERALL DESIGN DIRECTION

## Premium AI Operations Workspace

This is the primary design direction for the application.

Do not blindly copy any single company's interface.

Combine the best design characteristics of the following products:

### A. Linear — Primary interface inspiration

Use Linear as the main reference for:

- Application layout.
- Navigation.
- Sidebar organization.
- Information hierarchy.
- Typography.
- Spacing.
- Subtle borders.
- Compact interfaces.
- Component consistency.
- Interaction quality.

The application should feel organized, sophisticated, and effortless to navigate.

Reference: https://linear.app/

### B. Vercel — Technical configuration inspiration

Use Vercel as inspiration for:

- Technical settings.
- Configuration interfaces.
- Integration management.
- API-related interfaces.
- Model configuration.
- Deployment-related presentation.
- Structured technical information.

The interface should feel precise and reliable without becoming intimidating.

Reference: https://vercel.com/

### C. Stripe — Business dashboard inspiration

Use Stripe as inspiration for:

- Analytics.
- Data visualization.
- Usage reporting.
- Tables.
- Business metrics.
- Billing-related interfaces.
- Account management.
- Professional forms.

The information architecture must make business data understandable.

Reference: https://stripe.com/

### D. ElevenLabs — Voice experience inspiration

Use ElevenLabs as inspiration for:

- Voice selection.
- Audio playback.
- Voice configuration.
- Conversational testing.
- Agent interaction.
- Voice-related controls.
- Audio visualization.

Voice-related experiences should feel purpose-built rather than like ordinary dashboard forms.

Reference: https://elevenlabs.io/

### E. Retell AI — Operational voice-agent inspiration

Use Retell as inspiration for:

- Agent management.
- Call monitoring.
- Call history.
- Conversation transcripts.
- Operational information.
- Call analytics.
- Agent deployment workflows.

Reference: https://www.retellai.com/

### F. Apple — Design philosophy

Use Apple's Human Interface Guidelines as a foundation for:

- Clarity.
- Deference.
- Depth.
- Consistency.
- Feedback.
- Accessibility.
- Typography.
- Meaningful whitespace.
- Refined interactions.

Reference: https://developer.apple.com/design/human-interface-guidelines/

IMPORTANT:

These references represent different design influences, not separate interfaces to copy.

The final application must have ONE coherent design language.

---

# 4. BRAND PERSONALITY

The application should communicate:

- Premium quality.
- Technical sophistication.
- Trustworthiness.
- Intelligence.
- Simplicity.
- Reliability.
- Business readiness.
- Operational control.

Avoid making it look like:

- A generic AI startup landing page.
- A cryptocurrency dashboard.
- A gaming interface.
- An experimental AI laboratory.
- A generic shadcn dashboard template.
- A collection of unrelated cards and gradients.

The product should feel like a serious software platform that businesses can trust to handle their customer conversations.

The design should be modern without being trendy for the sake of appearing modern.

---

# 5. VISUAL DESIGN SYSTEM

Establish a centralized and reusable design system before redesigning application pages.

## 5.1 Color system

Develop a restrained, sophisticated color palette.

Establish tokens for:

- Primary background.
- Secondary background.
- Elevated surfaces.
- Primary foreground.
- Secondary foreground.
- Muted foreground.
- Borders.
- Dividers.
- Primary accent.
- Secondary accent.
- Success.
- Warning.
- Error.
- Information.

Do not automatically select purple gradients or bright blue accents simply because the product uses AI.

Analyze the existing brand identity before selecting the final palette.

Choose an accent color that gives the product a recognizable identity.

Avoid unnecessary gradients and excessive saturation.

## 5.2 Light and dark themes

Evaluate both light and dark visual directions.

Recommend the theme that best supports the application's brand, usability, and information density.

If the existing application supports both themes, refine both consistently.

Do not introduce an unnecessary theme architecture or change unrelated functionality.

## 5.3 Typography

Establish a deliberate typography system.

Prioritize:

- Excellent readability.
- Clear hierarchy.
- Appropriate font weights.
- Balanced line heights.
- Consistent heading sizes.
- Legible technical information.
- Clear distinction between labels, descriptions, headings, and metadata.

Use a high-quality modern sans-serif or the existing system font stack.

Use SF Pro-style typography only where appropriately available and licensed.

Avoid futuristic fonts that reduce readability.

## 5.4 Spacing

Establish a consistent spacing scale.

Pay particular attention to:

- Sidebar spacing.
- Page margins.
- Section spacing.
- Form spacing.
- Component padding.
- Table density.
- Modal spacing.
- Dashboard layouts.

Avoid arbitrary values throughout the application.

## 5.5 Shapes and surfaces

Use consistent corner radii.

Avoid excessive rounded cards and unnecessary nested containers.

Use:

- Subtle borders.
- Controlled shadows.
- Clear surface differentiation.
- Appropriate spacing.
- Restrained depth.

Glassmorphism and translucency should only be used when they have a clear functional or visual purpose.

## 5.6 Iconography

Use the existing icon library where possible.

Prefer consistent Lucide-style iconography if already available.

Avoid mixing multiple icon styles.

Icons should have consistent dimensions, stroke weight, alignment, and meaning.

---

# 6. DESIGN EACH PRODUCT AREA APPROPRIATELY

Do not force the entire application into one generic dashboard template.

Each area should have its own appropriate visual treatment while following the same design system.

## A. Marketing homepage

The homepage should communicate the product's value immediately.

Prioritize:

- Clear positioning.
- Strong headline.
- Concise product explanation.
- Convincing demonstration of the voice-agent experience.
- Clear primary call to action.
- Product screenshots or meaningful interface previews.
- Credibility and trust.
- Clear feature presentation.

Avoid generic AI landing-page patterns, excessive gradients, meaningless floating elements, and decorative animations.

Preserve existing authentication and access requirements.

Users must continue to authenticate before accessing protected testing functionality.

## B. Authentication and onboarding

Create a clean and frictionless experience.

Maintain existing authentication providers and logic.

Pay attention to:

- Login hierarchy.
- Form presentation.
- Loading feedback.
- Validation.
- Error handling.
- Successful redirects.
- Onboarding guidance.

Do not change authentication implementation.

## C. Main dashboard

This should feel like a professional AI operations workspace.

Prioritize:

- Clear agent overview.
- Agent operational status.
- Relevant activity.
- Useful business metrics.
- Quick actions.
- Agent creation.
- Recent calls or activity where available.
- Clear navigation.

Do not turn every metric into a large card.

Use information density intelligently.

## D. Agent creation

Agent creation should feel like a guided product experience.

Where supported, preserve the existing AI-assisted workflow:

- Ask what type of agent the user wants.
- Support relevant agent categories such as customer support, receptionist, and personal assistant.
- Generate a structured conversation-flow draft.
- Allow users to review and edit the generated flow.
- Support existing knowledge-document uploads.
- Require user agreement before final agent creation.

The experience should feel intuitive and conversational.

Avoid presenting a complicated collection of configuration fields all at once.

Progressively reveal advanced settings where appropriate without removing existing capabilities.

## E. Agent configuration

This is one of the most important parts of the application.

Design a coherent configuration experience for the capabilities that already exist:

- Agent identity.
- Voice selection.
- Language.
- Conversation instructions.
- Call behavior.
- Knowledge sources.
- Conversation flow.
- Model settings.
- Speech settings.
- Integrations.
- Deployment settings.

Organize related settings into meaningful sections.

Use appropriate controls for each type of configuration.

Avoid turning the entire configuration page into a long, unstructured form.

## F. Voice testing playground

This area deserves special attention.

It should feel like a dedicated conversational testing studio.

Prioritize:

- Clear microphone and call controls.
- Obvious conversation states.
- Voice activity visualization where available.
- Readable conversation transcripts.
- Audio playback controls.
- Clear user and AI message distinction.
- Loading and connection states.
- Error recovery.
- Test session information.

The interface must communicate whether the agent is idle, connecting, listening, processing, speaking, or disconnected, according to the actual states supported by the application.

Do not fake real-time audio activity.

Do not modify the existing voice pipeline.

## G. Call monitoring and history

Make operational information easy to understand.

Use clear layouts for:

- Call records.
- Call status.
- Duration.
- Dates and times.
- Agent information.
- Transcripts.
- Summaries.
- Call outcomes.
- Search and filtering.
- Relevant customer information.

Prioritize readability and efficient information retrieval.

## H. Analytics

Use Stripe-inspired data presentation.

Prioritize:

- Clear metric hierarchy.
- Meaningful charts.
- Appropriate time ranges.
- Understandable labels.
- Consistent chart styling.
- Useful comparisons.
- Readable legends.
- Responsive data layouts.

Avoid charts that look attractive but communicate nothing.

Only visualize data that the existing application actually provides.

## I. Integrations and technical settings

Use Vercel-inspired precision.

Configuration pages should feel structured, trustworthy, and technically clear.

Use consistent input layouts, explanatory descriptions, status indicators, and appropriate feedback.

Preserve all existing integrations and configuration behavior.

---

# 7. UI KIT — THE SOURCE OF TRUTH

Create a dedicated UI Kit page or an equivalent frontend-only development route.

This must become the visual reference for the entire application.

The UI Kit should contain:

### Foundations

- Color tokens.
- Typography.
- Spacing.
- Radii.
- Shadows.
- Borders.
- Iconography.
- Layout rules.
- Breakpoints.
- Animation principles.

### Core components

- Buttons.
- Inputs.
- Textareas.
- Dropdowns.
- Select menus.
- Navigation.
- Tabs.
- Cards and surfaces.
- Modals.
- Tooltips.
- Badges.
- Status indicators.
- Notifications.
- Tables.
- Empty states.
- Loading states.
- Form controls.

### Voice-specific components

Where relevant to existing functionality:

- Audio player.
- Voice selection control.
- Microphone control.
- Call status indicator.
- Conversation message.
- Transcript block.
- Voice activity visualization.
- Agent status indicator.
- Call summary presentation.

Every component should have appropriate states and responsive behavior.

Do not build the entire UI Kit immediately.

Start with foundational tokens, navigation, buttons, and two representative application-specific components.

Refine them before expanding.

Every new frontend component should follow the approved UI Kit.

The UI Kit is not a disposable demonstration page. It is the reference implementation for future frontend development.

---

# 8. REFERENCE SCREENSHOT ANALYSIS

I may provide screenshots, component references, or website URLs.

Analyze them carefully before implementation.

Extract:

- Typography.
- Font sizes.
- Font weights.
- Spacing.
- Alignment.
- Dimensions.
- Colors.
- Borders.
- Shadows.
- Surface treatments.
- Corner radii.
- Interaction patterns.
- Visual hierarchy.

Distinguish between:

1. What should be replicated.
2. What should be adapted.
3. What should be avoided.
4. What conflicts with the product's requirements.

Do not blindly reproduce an entire reference page.

Focus on the specific components or visual qualities I identify.

When I provide a screenshot of your generated interface alongside a reference:

- Identify the exact visual problems.
- Explain what the reference does better.
- Compare the relevant component properties.
- Propose specific corrections.
- Present an implementation plan.
- Wait for approval before substantial changes.

Avoid vague feedback such as "make it more modern."

Provide precise visual corrections.

---

# 9. IMPLEMENTATION STANDARDS

Use the existing frontend architecture.

- Reuse existing dependencies.
- Prefer existing Tailwind infrastructure.
- Prefer existing shadcn/ui components where appropriate.
- Maintain existing TypeScript types.
- Use reusable components.
- Centralize design tokens.
- Avoid unnecessary dependencies.
- Avoid duplicated styles.
- Avoid unnecessary abstractions.
- Maintain accessibility.
- Preserve performance.

Do not replace working components unnecessarily.

Do not refactor unrelated frontend functionality.

Do not make visual improvements that break usability.

The application must remain production-ready.

---

# 10. RESPONSIVE DESIGN

Every redesigned page must work across:

- Desktop.
- Laptop.
- Tablet.
- Mobile.

Do not simply shrink desktop layouts.

Adapt navigation, content hierarchy, controls, and interaction patterns for smaller screens.

Pay special attention to the voice-testing interface on mobile.

Maintain usability, readable typography, appropriate touch targets, and consistent visual quality.

---

# 11. VISUAL INSPECTION AND ITERATIVE REFINEMENT

Do not consider the first implementation final.

After implementing a component or page:

1. Run the application.
2. Inspect the rendered result.
3. Capture screenshots.
4. Compare against the approved design system.
5. Identify visual inconsistencies.
6. Refine spacing and alignment.
7. Refine typography.
8. Check responsive behavior.
9. Inspect interaction states.
10. Repeat until the result reaches the required quality.

Do not claim pixel-perfect accuracy without inspecting the actual rendered interface.

Treat the first result as a draft.

Expect multiple refinement cycles.

---

# 12. STRICT EXECUTION WORKFLOW

Operate like a senior product designer mentoring a capable frontend developer.

I can independently code and design. I expect thoughtful decisions, technical precision, and honest explanations.

Do not rush.

Use this workflow for every significant task:

PLAN → REVIEW → APPROVAL → IMPLEMENT → VISUAL INSPECTION → REFINEMENT → VALIDATION.

### Plan Mode requirements

Before implementing any significant design task:

- Read the applicable project instructions.
- Refer to the established design system.
- Inspect the relevant existing frontend components.
- Understand existing functionality.
- Identify API dependencies.
- Identify exact files to modify.
- Identify potential regressions.
- Explain the proposed implementation.

Wait for my approval.

Do not silently expand the scope.

Do not implement multiple complex pages in one uncontrolled operation.

Work page by page and section by section.

---

# 13. GIT AND CHANGE MANAGEMENT

Before modifying files:

- Inspect current Git status.
- Identify existing uncommitted changes.
- Preserve unrelated modifications.
- Do not reset the repository.
- Do not clean untracked files.
- Do not perform destructive Git operations.

After each significant milestone:

- Review the Git diff.
- List modified frontend files.
- Verify protected backend files are unchanged.
- Run relevant frontend checks.
- Test affected functionality.

Never automatically commit or push without authorization.

---

# 14. FINAL QUALITY CRITERIA

The redesign is complete only when:

1. The application has one coherent and recognizable visual identity.
2. The design combines premium aesthetics with technical usability.
3. The UI Kit is established and reusable.
4. Every redesigned page follows the same design system.
5. Voice-related interfaces feel purpose-built.
6. Dashboards communicate information clearly.
7. The application is responsive.
8. All existing functionality is preserved.
9. Existing APIs and backend behavior remain unchanged.
10. No backend files have been modified.
11. The rendered application has been visually inspected.
12. The frontend remains maintainable and production-ready.

---

# YOUR FIRST TASK: DESIGN SYSTEM PLANNING

Do not modify any files yet.

You already understand the application, so use that knowledge.

Your first task is to propose the complete design direction and implementation plan for the new design system.

Specifically provide:

1. Your proposed visual identity and design philosophy.
2. Your recommended light/dark theme direction.
3. Your proposed color palette and design tokens.
4. Your typography and spacing systems.
5. Your navigation and layout approach.
6. The first core UI Kit components.
7. Two representative voice-agent-specific components.
8. The exact frontend files you intend to create or modify.
9. How the design system will integrate with existing application pages.
10. How you will guarantee backend immutability.
11. How you will visually validate and refine the implementation.

Limit the first implementation milestone to:

- Design foundations.
- Application navigation.
- Buttons.
- Two representative application-specific components.

Do not start redesigning the entire application yet.

Present the plan with clear technical and design reasoning.

Wait for my approval before executing.

**FINAL PRINCIPLE: Build a premium AI operations platform, not another generic SaaS dashboard. Every design decision must improve the product's usability, clarity, consistency, and perceived quality without compromising existing functionality or backend infrastructure.**