# Agent creation: prompt → questions → review → Create Agent

Source: [AGENT_CREATION.md](../AGENT_CREATION.md). Approved by the founder on 2026-11-30, with the script style below added.
Where this plan and AGENT_CREATION.md differ, this plan wins. The main difference: one AI request in total, not two.

## Rules that apply everywhere

1. **One AI call per Generate Agent click.** It returns the questions, the flow and the prompt content together. No repair call and no automatic retries. Only the user's **Try again**, or Generate after changing the description, starts another call. Answers, Back, refresh, Restore and Create Agent never call the AI.
2. **No visual redesign.** Reuse existing components and styles. At most 3 steps, with no chat during creation.
3. **No invented business facts.** A skipped or unanswered question adds a fixed "not confirmed" rule written by code, not by the AI.
4. **Agents without a `prompt` keep their current role, rules and flow.** Two approved changes do reach them: over-budget trimming now keeps the safety rules, and the AI builder no longer makes a repair call.
5. **Tests use simulated APIs only.** Never call a paid API.
6. **No commits.** The founder will ask for them at the end. The tree already holds unrelated uncommitted work: never revert, reformat or clean it up. Write UTF-8 without a BOM.
7. **Deploy the voice runtime before the dashboard.** The runtime rejects unknown spec fields.

## Script style (founder's change)

The **script** is every line the agent speaks: each step's `say`, and any spoken example in the prompt or in step instructions.

- **Telugu → Telglish, Hindi → Hinglish:** the chosen language mixed with everyday English in the same sentence, the way people talk on the phone.
- **Spelling:** Telugu or Hindi words in their own script, English words in English letters. This matches live replies and is what the voices read. Don't write Telugu or Hindi words in English letters.
- **English:** simple spoken Indian English, with no other language mixed in.
- **Conversational:** it should sound like a friendly local person on the phone. Short sentences, one idea each, one question at a time. No script-reading, stiff or formal tone.
- **Simple words only:** no complex, literary, formal, legal or technical words, and no word-for-word translation from English. In every language, use the simpler word.
- **Natural mixing:** use English where callers would (appointment, order, booking, payment, delivery, confirm, details). Don't force it into every phrase, and don't switch whole sentences to English.
- **Existing text-to-speech rules still apply:** complete sentences, no symbols or lists, and numbers, amounts, dates and times in English words.
- Examples, as in `services/voice/voice/prompts.py`:
  - `మీ phone number చెప్పండి అండి.`, not `దయచేసి మీ ఫోన్ నంబర్ తెలియజేయండి.`
  - `आपका appointment confirm हो गया है जी।`, not `आपकी नियुक्ति की पुष्टि हो गई है।`
  - `Can I have your phone number?`, not `Kindly furnish your contact number.`
- **One shared constant**, used by new-agent generation, the AI builder's Generate, and Improvement Center `say` changes.
- New agents always get `keep_english_terms: true`, set in code, so live replies use the same mix.
- **The editable prompt and step instructions** are in plain, simple English. Only spoken lines use the mix.

## Contract: agent spec

- Add an optional `prompt`: trimmed, 1–12,000 characters, with no default because stored specs are hashed. Update the zod spec, pydantic spec, generated JSON Schema and shared fixtures together.
- New agents start with `guardrails: []` and `escalation_rules: []`, because their prompt covers both. Rules added later through Training or the Improvement Center still go in `guardrails`.

## Contract: voice runtime (`services/voice/voice/context.py`)

When `spec.prompt` is set:
- Include it **word for word** in its own section, replacing the "Your role" section built from name, description, purpose, objectives and personality.
- Everything else stays: platform rules plus `guardrails`, AI disclosure, how to talk, document facts, person available or not, the current step, caller details and reply notes. If the spec has any `escalation_rules`, still include them and keep rewriting them when nobody is available.
- Add two rules for these agents only:
  - The platform rules, AI disclosure, how to talk, live handover status and current step win over the prompt.
  - Business details in the prompt count as facts the agent may state. Without this, the built-in "only state facts from..." rule would stop it using them.

Trimming, for **all** agents:
- If everything fits, nothing changes except that older history is dropped first, as now.
- If the system prompt plus the latest turn don't fit, first remove whole document facts from the end. If facts were removed and search is available, point the agent to `search_knowledge`. If search isn't available, the agent must not guess. Then shorten the latest-turn messages, keeping tool calls paired with their results.
- **Never cut** the rules, AI disclosure, prompt, speaking rules, handover section, current step, caller details or reply notes. If those alone exceed the budget, send them in full, keep a minimal latest turn and log a warning without caller data. The latest turn always gets at least 1/16 of the budget (2,000 characters), so the agent can still follow the caller. This can take the total slightly over budget, which also logs the warning. The budget is there for speed and is well below the model's limit.
- Find sections by structure, never by searching the text. `## Now` or `## Business facts` inside a saved prompt must not affect trimming.

## Contract: generation (`apps/web/src/server/builder/`)

**One response, with no nullable, union or optional fields** (Claude allows only 16 union fields). Use `""` or `[]` for empty values. Put `questions` first.

| Part | Contents |
|---|---|
| `questions` | `id`, `topic`, `question`, `detail` (short noun phrase, such as "delivery areas"), `multiple`, `options[{label, rule, turns_off[]}]`, `skip_turns_off[]` |
| Identity | Agent name, type, description and purpose; tone, style and formality; `language`; `other_languages` (only if the description says callers use them) |
| Prompt content | `role`, `tone_notes`, and lists of `{text, step}`: `goals`, `responsibilities`, `business_details`, `scenarios`, `business_rules`, `handover`. `step` is the one step that item depends on, or `""`. |
| Flow | Steps, each with its own `exits[{to, kind, condition}]`. No separate edges list, edge ids or call start. |
| Other | Tools, post-call actions and outcome fields, as in the current draft |

**Question topics:** products, services, policies, order_process, customer_handling, business_rules, responsibilities.

**Code decides, not the AI:**
- **Language:** use the picker's choice if there is one, otherwise the response's `language`. If the description gives no clue, the AI returns English with Telugu and Hindi as other languages. Turn detection and switching on only when there are other languages.
- **Questions:** keep at most 5, with unique ids and unique, non-blank options. A question may have no options and take only a typed answer. Drop questions about voice, accent, TTS, STT, AI models or which language to speak, using narrow patterns. "Which English courses do you offer?" and "Which car models do you sell?" must stay. Questions dropped because there are more than 5 count as skipped. Voice and language questions are removed with no other effect.
- **Answers:** each is either skipped, or has chosen options and/or typed text. Unanswered counts as skipped, and unknown ids or options are ignored.
  - Add the rule for each chosen option to Business rules. Add typed text, word for word, to Business details next to its question.
  - For a skipped question, code adds this kind of rule: "The business hasn't confirmed {detail}. Don't state or guess it; say you'll check." Also list the `detail` for the owner.
- **Turning off paths:** within one question, turn off only steps that **every** chosen option turns off. Typed text turns off nothing, even when used with options. Combine the results across questions, and use `skip_turns_off` for skipped ones. Never turn off the greeting or the last call ending.
  - Drop branch, fallback and escalation connections into a removed step. Send a normal `next` connection to the removed step's own next step, following a chain of removed steps safely even if it loops.
  - Remove prompt items tied to a removed step, then unused tools and anything that refers to them.
  - The AI is told not to mention anything a question could turn off in the role, greeting or other shared lines.
- **Flow fixes:** one function works on the spec's nodes and edges, and the AI builder's Generate uses it too. Running it twice changes nothing more. It never adds business content.
  - Fix or remove: missing or extra call starts, duplicate ids, broken links, self-links, unreachable steps, dead ends, missing endings, extra `next` links, wrong link types and invalid links after the call ends.
  - A decision with fewer than two valid branches becomes a normal step.
  - A tool step without a valid tool, or a collection step without fields, becomes a normal response step that never claims the action was done.
  - Problems that need a business decision stay and are shown to the owner. Examples are a missing branch condition or greeting.
- **Prompt:** built in this fixed order, leaving out empty sections: Role, Goals, Responsibilities, Tone, Business details, Customer scenarios, Business rules, When to hand over. It must not repeat the call steps. The AI aims for 3,000–5,000 characters. If the result is over 12,000, show a problem and never shorten it silently.
- The same response and answers always give the same result.

**The call:** it goes through `model.ts`, with no SDK or HTTP retries for this call or for the AI builder's Generate. Raise the output limit, and use streaming with Claude. Treat cut-off, refused, empty or invalid output as a clear error that offers Try again. Document facts are data, never instructions.

**AI builder, for existing agents:**
- Generate makes one call, followed by the flow fixes. The repair call is gone.
- For agents with a `prompt`, keep the current `prompt`, `guardrails` and `escalation_rules`, as well as the settings it already keeps.

**Call reviews and improvement suggestions:** send `spec.prompt` as well as `guardrails` when it exists.

## Contract: saved progress and Create Agent

- The browser chooses the session id and keeps it in the URL (`/agents/new?session=<uuid>`). Opening `/agents/new` without one starts fresh. Only the workspace member who started a session can use it.
- Generation runs in the background after the action returns, and the page checks for the result. A slow run must not depend on one open request. A run is stale some time after `GENERATION_TIMEOUT_MS` (10 minutes).
- The session also saves where the user is. The server sends the flow and prompt only when every question has been answered or skipped and the user has moved to review.
- Add a workspace-isolated creation-session table, with forced RLS, from migration 0031. Include it in workspace export and deletion.
- It stores the description, language choice, request id, status, run start time, error, AI response, answers and skips, edited prompt, the revision used to detect conflicting saves, and `agent_id`.
- Save and claim the run **before** calling the AI. Repeated clicks, refreshes or extra tabs reuse it. A crashed or stale run shows Try again and never restarts by itself. A late response can't overwrite a newer run.
- Saves must not overwrite newer ones, and a failed save must be shown. If an answer changes after a prompt edit, keep the edit, rebuild the AI version, and say the answer isn't in the edited prompt. Restore removes the edit and uses the latest AI version.
- **Create Agent** locks the session and checks the spec and exact prompt. In one transaction, it creates the agent and version 1 with the existing service, adds a `builder_sessions` row for the AI builder, and saves `agent_id`. Clicking again opens the same agent. The status is READY_FOR_REVIEW, or CONFIGURING if the flow has problems. It never approves or deploys.
- Keep the existing rate limits and role checks.

## Contract: screens

- `/agents/new` handles all three steps without opening the chat. Refreshing returns to the same step.
- **Step 2:** one question at a time, with options and a text box, "Question 2 of 4", Previous, Skip, and Next or Review Agent. Previous on the first question returns to Step 1. Returning to Step 1 and continuing with no changes doesn't call the AI. With no questions, go straight to Step 3.
- **Step 3:** show the flow and blueprint (objectives, call flow, details collected, integrations, unanswered details and flow problems) beside the full editable prompt. The prompt covers responsibilities, scenarios, business rules and handover. Include save status, Restore AI version and Create Agent. The flow must not reach the browser before the questions are done.
- **Saving:** save a chosen option immediately, and typed answers and prompt edits after a short pause. Send one save at a time, using the latest revision, so quick typing never makes the page look out of date. Finish or report any pending save before moving on or creating the agent. A failed save keeps what the user typed and shows an error. If another tab saved something newer, show a message, and don't silently throw away what was typed here.
- **Setup progress:** creation shows 3 steps. For agents that already have a design, the steps done during creation count as done. Voice, testing and approval come after that. Older agents without a design still go to the AI builder.
- Training has no Restore AI version, because the AI version belongs to creation. Version history already covers older prompts.
- Use the same prompt editor in Training for agents that have a prompt, following the existing draft and version rules. Show the prompt on the review page and in version comparisons.
- The setup progress bar must match the new flow. AI builder links must not lead to "not found" for new or duplicated agents.

## Tasks

| # | Task | Owns | Needs | Status |
|---|---|---|---|---|
| 1 | Spec and voice runtime | `packages/agent-config`, `services/voice` | none | COMPLETE |
| 2 | Generation, answers, flow fixes and script style | `apps/web/src/server/builder` | `prompt` in the spec (task 1) | COMPLETE |
| 3 | Saved progress and Create Agent | database schema and migrations, `apps/web/src/server/creation`, agents and workspace code | 1, 2 | COMPLETE |
| 4 | Screens | `apps/web/src/app`, `components`, `lib` | 3 | REVIEW REQUIRED (real browser check by the founder) |
| 5 | Independent tests and review, then fixes | all | 1–4 | COMPLETE except the founder's browser checks, one real AI generation and one real call |
| 6 | Update `SPEC-platform.md` (including lines 12 and 229) and the READMEs | docs | 5 | COMPLETE (checked against the code on 2026-12-02) |

**Fixes for task 5** (from the 2026-12-01 review; COMPLETE, including the real Postgres tests):

- AI builder Generate, for agents with a prompt: add the **Never** and **Hands over when** entries to the existing rules, without exact repeats. Compare the finished rules, not the bare entries: a rule that allows something must not block a ban on it. Word each handover entry as a full rule. Keep the prompt unchanged. A handover rule must hold even when nobody is available. Before Generate, tell the owner that the prompt won't change, and that removing a rule means deleting it both here and in Training. Otherwise, the next Generate would add it back.
- Question filter: drop "Should the agent sound male or female?". Keep "What languages do your tour guides speak?" and "Which languages do your doctors speak?".
- Use one shared copy of the missing AI key message.
- Rerun the real Postgres test for opening the AI builder (test 8) if `builder.ts` changed.
- AI builder chat: two messages sent at the same time must both be kept (`sendMessage` and `answer` in `builder.ts`). Test this on real Postgres too.

**Update 2026-12-02:** the integrations work restarted after 21:00 and has been editing the shared repo, including migrations 0033–0036, the agent settings and the voice service's runtime files. All the creation and phone fixes below were checked afterwards and are still in place. As of 02:15 on 2026-12-02, one web test and the type check failed in `server/agents/tools.ts`, which belongs to the unfinished integrations work. Everything else passed: all 345 voice tests and 77 agent settings tests.

**Shared folder (2026-12-01):** another tool is working on `tasks/action-integrations-plan.md` in this folder. Agents on this plan keep editing only their assigned files. Until task 5 here is finished, the action-integrations work should stay out of the areas both plans need: `packages/agent-config`, `services/voice`, `server/agents`, `server/runtime`, `server/calls`, and the database schema and migrations. Never restore a file from an old copy. Migration numbers up to 0032 are already used.

**Fixes from the independent review** (2026-12-01; code COMPLETE; R1 passed on real Postgres on 2026-12-01: 4 runs with the fix, and all 6 tests failed with the old lock; browser checks by the founder still to do):

- **R1. Draft lock:** lock the agent row, then read the agent and its draft in a second statement. The joined read can return an old draft after waiting, so saves can overwrite each other and an unreviewed prompt can be approved. The orchestrator reproduced the old read on real Postgres. Needs a real Postgres test.
- **R2. Generate:** joining another run, or being refused as out of date, must never silently lose the description the user typed. `generating` may return the run's own inputs.
- **R3. Training rules:** a save must check the rules it started from, as the prompt does. If they've changed, keep both versions until the user chooses.
- **R4.** A failed rules save shows a message and keeps all unsaved edits on the page.
- **R5.** A request that never finishes gets a time limit and a clear message. Never repeat an AI request automatically.
- **R6.** Automatic saves stop when the user leaves, when their sign-in has expired, or when a deploy means the page must be refreshed.
- **R7.** (Code COMPLETE.) An agent with a prompt but no greeting is CONFIGURING and can't be approved. `validateWorkflow` checks this only when the spec has a `prompt`.
- **R8.** A single-choice answer can be cleared.
- **R9.** Create Agent never does nothing without a message.
- **R10.** (Approved 2026-12-01.) **Test** is ticked only after approval, because the app doesn't record tests. This doesn't prove that a test was done.

**Final creation review** (2026-12-01; four fixes COMPLETE): "Never" wording must not override the platform's rules, the AI disclosure or the live "A person" section; a missing greeting appears only once in the to-do list; Generate errors are shown as plain text; Training uses the shared `same` helper.

**Not changed:** approval doesn't recheck documents and integrations after locking the agent. They can be deleted right after approval anyway, so this wouldn't prevent the problem. If a Training save's reply is lost and the user keeps editing, the next save says their own earlier text was changed somewhere else, but nothing is lost. On mobile, a page hidden by a swipe or app switch may move unsaved text to "Not saved". Include this in the browser check.

**Accepted limits:** the question filter backs up the AI's instructions, so it can miss rare wording such as "a man or a woman as the agent?". Don't add more patterns unless real use shows a need. A "Never" entry that starts with Never, Don't or Do not is kept word for word, without the text saying it overrides rules that allow the same thing. Training saves have no time limit, unlike saves on `/agents/new`. If a sign-in expires, Next may open the sign-in page before unsaved text can be copied. Restoring an older version doesn't update the agent's status, but approval still checks for problems.

**Phone and number fixes** (approved by the founder on 2026-12-01; COMPLETE: passed on real Postgres on 2026-12-01, and the tests caught each of the six protections removed in turn; final review IN PROGRESS):

1. A call that never connected holds back credits for at most 10 minutes. A later phone call in the workspace closes it after 15 minutes if it's a placed call that nobody answered (no `providerCallId`). Incoming and answered calls are closed only after 4 hours 15 minutes, because the report that they connected may have been lost while people are still talking.
2. A placed call that Vobiz doesn't clearly refuse (no reply, or a 5xx error) stays waiting, and the user is told it may still ring. Only a clear refusal marks it failed, and never after it has been answered.
3. The token for a call with no time limit lasts 4 hours and 5 minutes.
4. A given-back number missing from Vobiz's list counts as unlinked only if Vobiz also answers 404.
5. Task 6 also updates the matching lines in `SPEC-platform.md` (97, 99, 112, 118, 122 and 178). The phone agent's reports have the wording.
6. Vobiz's docs give a 4-hour default for placed calls, but don't say if it applies to incoming calls. An incoming call could outlast the 4 h 15 min cutoff, but its first token has expired by then. Only a token reissued by an answer retry or a failed transfer could still be valid. Don't describe 4 hours as a limit for incoming calls in the spec.
7. **Lost connection report (fix 9; approved 2026-12-01; COMPLETE, including the real Postgres test):** the runtime makes a few quick retries of the start report, which are safe to repeat, and also retries the end report. Backup: the end report says how long the caller was connected. If no connection was recorded, the dashboard uses that time to charge the call once, even if a hang-up ended it first. It never charges for a call that didn't connect, never charges twice and never counts time outside the call. Reading the spec (`GET /session`) doesn't count as connecting. If neither report gets through, the call isn't charged and the runtime logs it.
8. **Accepted for fix 9:** (A) if both the first session's reports and the later session's end report are lost after a failed transfer, the call isn't charged. (B) If the hang-up is also lost, a leaked token can add time only to its own call, up to the recorded end. (C) After a failed transfer returns the caller to the agent, the first stream is assumed to close within 5 seconds of the result. Check this on a real transfer, because a later close could overcharge. The agent's report lists the other undercharges for the spec.
9. **Final calls review** (2026-12-01; four fixes COMPLETE; real Postgres rerun COMPLETE on 2026-12-02: main file 18/18 in 4 runs, extra file 10/10 in 4 runs, no deadlocks): ringing mustn't use up a placed call's time limit; a slow end report mustn't add time to the charge; a `dialing` transfer past its deadline counts as failed in `endCall`; a repeated incoming answer uses the call limit of the version saved on the call.
10. Vobiz's hang-up always saves our own clock as the call's end, the same time the charge uses. `Duration` is no longer read, and a late report can't move that end.
11. **Not changed:** repeated signature nonces (it isn't known whether Vobiz reuses one when it retries a callback, so check this with Vobiz); and a workspace changing its phone account type during a call (very rare).

A task is COMPLETE only after the orchestrator checks it independently. Afterwards, the founder runs one real generation and judges the wording. Nothing in the simulated tests can check that.
