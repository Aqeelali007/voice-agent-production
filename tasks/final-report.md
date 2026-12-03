# Final report: new features brief (new_features.md)

Date: 2026-11-17. Written for the founder.

How to read this report:

- "Verified" means I checked it myself in the code or by running a command on 2026-11-17.
- "From the work log" means it comes from `tasks/todo.md` and I did not re-check it.
- Nothing here was tried on a live call, a real phone line or a real AI model. By your instruction, all tests use stand-ins ("fakes") for the paid services, and nobody judged how anything sounds.

A few words used below:

| Word | Meaning |
|---|---|
| Dashboard | The website where businesses set up agents and read their calls (`apps/web`). |
| Runtime | The program that runs the live conversation (`services/voice`). |
| Spec | The saved design of one agent: its flow, voice, languages and settings (`packages/agent-config`). |
| STT | Speech to text: turns the caller's voice into words. |
| TTS | Text to speech: turns the agent's words into a voice. |
| Barge-in | The caller talks over the agent. |
| Backchannel / listening sound | A short "mm-hm" the agent plays while the caller is still talking. |
| Migration | A script that changes the database's structure. |
| RLS | Row-level security: the database itself stops one workspace from seeing another's rows. |
| Fake | A stand-in for a paid service, used in tests so nothing real is called. |

---

## 1. The existing architecture

Verified by reading the code.

| Part | What it is |
|---|---|
| Dashboard (`apps/web`) | Next.js 16 website. Data in Postgres through Drizzle. Every workspace's rows are guarded by RLS; the code reaches them only through `withOrg`. Database changes are migrations in `apps/web/drizzle`. |
| Runtime (`services/voice`) | Python, built on Pipecat. One pipeline per call: STT, the AI model, TTS. |
| Speech to text | Whichever key is set wins, in this order: Sonex (your choice), ElevenLabs Scribe, Soniox (`voice/pipeline.py`, `make_stt`). |
| AI model on calls | Sarvam's Gemma model (`voice/llm.py`). |
| Voices | Sarvam and Cartesia (`voice/tts.py`). |
| Shared spec (`packages/agent-config`) | One agent design, checked the same way in three places: TypeScript (zod), a JSON schema, and Python (pydantic, `voice/spec.py`). |
| How they talk | The runtime calls the dashboard's `/api/runtime/*` routes with a signed session token per call. |
| Knowledge | Documents read by `services/knowledge`; search uses local embeddings (Ollama). |

Rule that matters for every new setting: deploy the runtime before the dashboard. The runtime refuses designs with fields it does not know (verified in `SPEC-platform.md`, "Deploying a spec change").

---

## 2. Features implemented

Status of each phase is from the work log. Where a test proves it, see the matrix in section 8.

| Phase | What was built | Where |
|---|---|---|
| 1. Language switching | The call keeps three languages apart: the agent's main one, one chosen on the Test page, and one the agent heard. A choice always wins. Switching moves STT, voice and prompt together. A failed switch shows an error and can be retried. The choice survives a reconnect. | `voice/flow.py`, `voice/pipeline.py`, Test page |
| 1. Barge-in audit | No gaps found; tests added for Scribe, Sonex and typed calls (from the work log). | `tests/test_barge_in.py` |
| Part 8. Analytics | Summary cards, charts (calls over time, outcomes, length, languages, weekday-by-hour, agents, intents), one filter row, click-through to the matching calls, technical section with typical and slow-end speeds. | `/analytics`, `server/calls/analytics.ts` |
| 2. Speech delivery | Optional `speech` settings: listening sounds (off by default), matching the caller's pace (on by default), how to address callers, pronunciations. Stage directions, markdown and emojis never reach the voice. The prompt sets reply length by need, limits fillers, and lists the last three openings not to reuse. | `voice/speech.py`, Voice page |
| 3. Agent setup | Eight industry templates; a requirements form beside the builder chat; a simple flow view over the same saved flow as the detailed editor; setup progress on every agent page. | `/agents/new`, builder, flow pages |
| 4A. Improvement Center | After a phone call ends, the AI analyses it once. Problems seen in 3 or more calls become a recommendation with the exact change and the calls behind it. Approving puts the change into a new draft version, never the live one. Promises the agent made ("commitments") are listed for staff to follow up. | `/improvements`, `/follow-ups`, `server/improvements/` |
| 4B. Unclear speech | Words the STT was unsure of are flagged to the agent for one reply. After 3 hard-to-hear turns the agent offers a way out. | `voice/speech.py`, `voice/context.py` |
| 5. Call length | Per-agent time limit, enforced by the runtime: a warning before the end, then a fixed goodbye and hang-up. A call ends only once. | `voice/ending.py`, Voice page "Call length" |
| 5. Human handoff | On/off, team hours and time zone, destination, fallback. The agent offers a person only while handoff is on and in hours. A transfer counts as done only when the phone system says so. With no phone system yet, every transfer fails honestly and the caller gets the fallback. | `voice/handoff.py`, Voice page "Human handoff" |
| 6. Call quality | Measured checks from the call record, and the AI's pass/fail verdicts with quotes, kept apart. No single score. Shown on the call page and in analytics. | `lib/quality.ts`, call page, analytics |
| 6. Testing Studio (smallest) | Eight customer types pre-fill a new test scenario; failed scenarios show the judge's suggestion. | Test page |

---

## 3. Existing bugs fixed

All from the work log; I did not re-run the old failures.

The brief's first phase found no barge-in gaps. Most fixes were problems found by review in the new work before it was accepted:

| Found in | Fix |
|---|---|
| Phase 2 | Sarvam listening sounds used the wrong language field, so they would never have played. |
| Phase 2 | A listening sound could play before the reply on Sonex, or over a caller who had started talking again. |
| Phase 2 | The clip cache could keep bad audio. |
| Phase 4 | Angle brackets in call text could break out of the AI's data fence; wider masking of personal details; a late analysis run could overwrite a newer one. |
| Phase 5 | The goodbye at the time limit could be cut off by the interruption sent just before it. |
| Phase 5 | A reconnect restarted the time limit; it now counts from the call's recorded start. |
| Phase 5 | A transfer could be tried after the call's end was decided; a late success could be confirmed. |
| Phase 5 | A call cut off by the limit was counted as "completed" in analytics. |
| Phase 6 | Ten review fixes, including: measured pass rates counted calls still in progress; quotes the AI made up were accepted. |
| Before the brief | The retention setting showed the old choice after saving (a form reset). |

---

## 4. Database migrations

Verified with `git status --short apps/web/drizzle` and by reading the files.

Since the only commit (7c9c1e9) the database was rebuilt for the platform: `0000_init.sql` changed, the old `0001_voices.sql` was deleted, and `0001` to `0019` are new. The ones the new-features brief added:

| Migration | What it does |
|---|---|
| `0017_improvement_center.sql` | New tables `call_analyses` (one per call), `recommendations` (one per agent and problem), `call_commitments` (promises from a call). Each is tied to its workspace, and deleted with its call or agent. RLS on. |
| `0018_improvement_center_force_rls.sql` | Forces RLS on those three tables, so even the table owner is guarded. |
| `0019_call_quality.sql` | Adds an optional `evaluation` column to `call_analyses` for the AI's quality verdicts. Older analyses keep it empty. |

The time limit, handoff and speech settings live inside the agent's saved design, so they needed no migration.

The other new migrations came before the brief (platform work): `0001_force_rls`, `0002_agents`, `0003_agents_rls_and_frozen_versions`, `0004_builder_sessions`, `0005_builder_sessions_force_rls`, `0006_knowledge`, `0007_knowledge_force_rls`, `0008_local_embeddings`, `0009_integrations`, `0010_integrations_force_rls`, `0011_scenario_runs`, `0012_scenario_runs_force_rls`, `0013_calls`, `0014_calls_force_rls`, `0015_settings_and_rate_limits`, `0016_workspace_settings_force_rls`.

---

## 5. API endpoints

Verified by reading `apps/web/src/app/api` and the runtime's code.

Dashboard routes (all new since the only commit):

| Route | Used by | Changed by the brief |
|---|---|---|
| `POST /api/runtime/call` | Runtime, when a call starts. Answers with the call's recorded start time. | Yes: returns `started_at`, so a reconnect gets only the time left. |
| `PATCH /api/runtime/call` | Runtime, when a call ends. | Yes: after answering, it starts the summary and (phone calls only) the post-call analysis and recommendations. |
| `GET /api/runtime/session` | Runtime: the agent's design for this call. | No |
| `POST /api/runtime/knowledge/search` | Runtime: search the agent's documents. | No |
| `POST /api/runtime/tools/[id]/execute` | Runtime: run a connected tool. | No |
| `POST /api/documents` | Dashboard: upload a document. | No |
| `GET /api/export` | Dashboard: download the workspace's data. | No (new tables are part of the workspace's data; not re-checked) |
| `POST /api/voice-preview` | Dashboard: hear a voice sample. | No |
| `/api/auth/[...all]` | Sign-in. | No |

Runtime endpoints: `GET /health` (`voice/health.py`; now also refuses handoff hours in a time zone it cannot read), `POST /scenarios/run` (`voice/scenarios.py`), and the test page at `/client` (`voice/talk_page.py`). `voice/runtime_api.py` has no endpoints of its own: it is the runtime's client for the dashboard routes above.

Most dashboard actions (approve a recommendation, save settings and so on) are Next.js server actions, not API routes.

---

## 6. Files and modules changed

`git status` lists 255 changed, new or deleted paths since the only commit. That includes the whole platform rebuild before this brief. The main modules for this brief:

| Area | Files |
|---|---|
| Runtime | `voice/speech.py` (new), `voice/ending.py` (new), `voice/handoff.py` (new), `voice/flow.py`, `voice/pipeline.py`, `voice/prompts.py`, `voice/context.py`, `voice/bot.py`, `voice/health.py`, `voice/spec.py`, `voice/tts.py`, `voice/sonex.py` |
| Runtime tests | `tests/test_speech.py`, `test_language.py`, `test_barge_in.py`, `test_clarify.py`, `test_ending.py`, `test_handoff.py`, `test_turns.py`, `test_sonex.py`, and others |
| Shared spec | `packages/agent-config/spec.ts`, `agent-spec.schema.json`, `spec.test.ts`, new fixtures for speech, call limit and handoff |
| Dashboard logic | `lib/quality.ts`, `lib/personalities.ts`, `lib/agent-templates.ts`, `lib/flow/phases.ts`, `lib/setup-progress.ts`, `lib/versions.ts`, `lib/capabilities.ts`, `server/improvements/*`, `server/calls/analytics.ts`, `server/calls/filters.ts`, `server/scenarios/*`, `server/builder/*` |
| Dashboard pages | `/analytics`, `/improvements`, `/follow-ups`, `/calls/[id]` (analysis, quality, handoff summary), `/agents/new` (templates), agent Voice page (`call-settings.tsx`), flow pages (`flow/simple`), Test page (`add-scenario.tsx`, `activity.tsx`) |
| Migrations | `0017`, `0018`, `0019` (section 4) |

---

## 7. Provider limits discovered

From the code (verified) and the work log.

| Provider | Limit | Effect |
|---|---|---|
| Sonex (your chosen STT) | Has no language setting; it detects the language itself. | On Sonex, a language switch changes only the prompt and the voice, not the STT. Verified in `voice/pipeline.py` and `test_sonex_gets_no_update_but_the_prompt_and_voice_switch`. |
| Sonex | Gives no confidence per word. | The "unclear speech" feature (4B) does nothing on Sonex (from the work log; the code skips turns with no confidence). |
| Sonex | Closes its stream after 30 s of silence or 10 minutes. | The runtime reopens it at once, in a loop with no attempt limit (verified in `voice/sonex.py`). |
| Smart Turn (turn detection) | Does not know Telugu; called most pauses "done" in simulations. | Turn timing is the founder's chosen setting, not tuned (from the work log and code comment). |
| Sarvam model | Sometimes sends a function call as plain text. | The runtime catches it so the caller does not hear it (verified in `voice/llm.py`). |
| Voice catalogue | Has no gender field. | No male/female filter (from the work log). |
| Your own Cartesia voices | Take speed only. | Other voice settings are hidden for them (`lib/voice-settings.test.ts`). |
| Phone line | None chosen yet. | No transfers, no caller number, no outbound calls. |

---

## 8. Tests run and their results

Run by me on 2026-11-17. All use fakes; no paid service was called.

| Command | Where | Result |
|---|---|---|
| `npm test` | `apps/web` | 35 files, **329 passed**, 0 failed |
| `npm run typecheck` | `apps/web` | Passed (exit 0) |
| `npm run lint` | `apps/web` | Passed (exit 0) |
| `npm test` | `packages/agent-config` | 1 file, **57 passed** |
| `uv run pytest` | `services/voice` | **259 passed**, 0 failed, 4 warnings (deprecation notices from Pipecat) |
| `uv run ruff check` | `services/voice` | All checks passed |

The known flaky backchannel test passed on this run; no re-run was needed.

Before my new tests the counts were 327 (dashboard) and 258 (runtime). I added 3 tests:

| File | Test | Proves |
|---|---|---|
| `services/voice/tests/test_language.py` | `test_a_call_set_to_telugu_stays_telugu_when_the_agent_hears_english` | A call set to Telugu keeps Telugu STT, voice and prompt even when the agent thinks it hears English. |
| `apps/web/src/app/(app)/agents/[id]/test/activity.test.tsx` | "a language switch that failed is a visible error line, naming the language and why" | A failed language switch shows as a red error line on the Test page. |
| `apps/web/src/app/(app)/analytics/charts.test.tsx` | "one call still in progress: each empty panel says so, and no figure reads NaN or Infinity" | Analytics panels with nothing to show say so, with no broken numbers. |

None of them exposed a product bug.

### Part 13 acceptance matrix

How each bullet is rated:

- **PROVEN**: our own code decides the behaviour, and a test drives that code and checks the result. It passes.
- **PARTLY**: our part is tested, but the result also depends on something only simulated in tests: a real speech or voice service, the AI model following an instruction, live audio, a phone line, or a click checked only in a browser. Or only part of the bullet is built.
- **NOT PROVEN**: no test, or not built.

Counts: **28 PROVEN, 14 PARTLY, 1 NOT PROVEN** (43 bullets).

Runtime test files are in `services/voice/tests/`; dashboard ones under `apps/web/src/`.

#### Speech and TTS

| # | Bullet | Tests | Rating | Why |
|---|---|---|---|---|
| 1 | Over 3 s of speech gets a contextual backchannel only at a suitable moment | `test_speech.py`: `test_a_long_turn_gets_one_backchannel_in_the_calls_language_at_a_pause`, `test_no_backchannel_without_a_safe_opening` (6 cases), `test_a_backchannel_in_a_real_turn_leaves_the_turn_and_its_transcript_alone`, `test_no_backchannel_once_smart_turn_has_called_the_turn_done_while_sonex_finishes` | PARTLY | Timing rules proven. The sound is picked from a short fixed list per language, not from what the caller said. Off by default. Never tried with live audio. |
| 2 | Short statements get no needless acknowledgement | `test_no_backchannel_without_a_safe_opening[short statement]` (2.5 s: nothing plays) | PROVEN | |
| 3 | Acknowledgements fit the active language | `test_a_backchannel_follows_the_calls_language_once_its_clips_are_made`, `test_a_long_turn_gets_one_backchannel_in_the_calls_language_at_a_pause` | PROVEN | |
| 4 | The same filler is not repeated too often | `test_backchannels_keep_their_cooldown_and_never_repeat_the_last_phrase`; `test_the_prompt_has_the_length_acknowledgement_hesitation_and_honorific_rules` | PARTLY | Listening sounds: cooldown and no repeat proven. Fillers inside replies are an instruction to the AI; whether it obeys is not tested. |
| 5 | Answers do not always start with "Okay" | `test_recent_openings_reach_the_prompt_after_replies` | PARTLY | The last three openings reach the AI with "start differently". The AI's obedience is not tested. |
| 6 | On interruption, speech stops and old audio is dropped | `test_barge_in.py`: `test_scribe_call_caller_speech_cuts_the_reply_off`, `test_sonex_call_caller_speech_cuts_the_reply_off`, `test_text_call_a_new_message_cuts_the_reply_off`; `test_speech.py`: `test_an_interruption_clears_a_playing_clip_from_the_output`, `test_an_interruption_drops_a_half_received_annotation`, `test_a_barge_in_still_cuts_the_reply_off_with_backchannels_on` | PARTLY | Proven in the pipeline with fake STT and voice. Not checked with a real voice service's buffers or a live line. |
| 7 | No agent speech while the caller talks, except listening sounds | `test_no_backchannel_without_a_safe_opening[agent speaking, caller goes on]`, `test_a_clip_stops_as_soon_as_the_caller_goes_on_or_the_call_is_interrupted`, the barge-in tests above | PARTLY | Same as 6. |
| 8 | After a barge-in, an acknowledgement follows the configured 300 ms rule and is optional | `test_the_barge_in_note_is_only_in_the_reply_after_an_interrupting_turn` (shows the optional note, one reply only) | **NOT PROVEN** | No 300 ms setting exists. The acknowledgement is a "only if it fits" instruction to the AI in the reply after the caller's turn ends. Turn end uses the fixed 0.25 s silence plus Smart Turn. |
| 9 | Simple questions get short answers | `test_the_prompt_has_the_length_acknowledgement_hesitation_and_honorific_rules` | PARTLY | Instruction to the AI only; answers from a real model not checked. |
| 10 | Complex questions get enough explanation | same | PARTLY | Same. |
| 11 | Caller pace affects delivery without odd imitation | `test_pace_follows_a_fast_or_slow_caller_by_at_most_ten_percent_after_two_turns`, `test_pace_is_smoothed_and_ignores_short_turns`, `test_pace_sync_updates_the_voice_at_a_reply_start_only_past_the_threshold`, `test_a_fast_caller_speeds_the_voice_up_from_the_reply_to_their_second_turn`, `test_no_pace_change_when_matching_is_off_or_in_text_mode` | PARTLY | Speed change capped at 10% and smoothed: proven. How it sounds: not judged, by your instruction. Pace baselines untuned. |

#### Language

| # | Bullet | Tests | Rating | Why |
|---|---|---|---|---|
| 12 | Telugu stays Telugu when set | `test_language.py`: `test_a_call_set_to_telugu_stays_telugu_when_the_agent_hears_english` (new), `test_by_default_the_services_start_in_the_calls_language` | PROVEN | |
| 13 | Telugu to English switches the STT | `test_a_switch_moves_the_stt_the_tts_and_the_prompt[te-IN-en-IN-*]`, `test_scribe_reconnects_in_the_new_language_without_losing_the_callers_audio` | PROVEN | On Sonex the STT is not switched (it has no setting; see section 7). |
| 14 | English to Telugu switches the STT | `test_a_switch_moves_the_stt_the_tts_and_the_prompt[en-IN-te-IN-*]` | PROVEN | Same Sonex note. |
| 15 | Hindi switching works | `test_a_switch_moves_the_stt_the_tts_and_the_prompt[hi-IN-en-IN-*, en-IN-hi-IN-*]`, `test_a_failed_switch_is_reported_and_a_switch_to_another_language_recovers` | PROVEN | Same Sonex note. |
| 16 | Language settings survive reconnects | `test_the_chosen_language_survives_a_reconnect_and_detection`, `test_the_consoles_choice_is_read_from_the_start_body_or_a_message` | PROVEN | The Test page resends the choice on reconnect; the browser part is from the work log. |
| 17 | Voice and language follow the settings | `test_a_switch_moves_the_stt_the_tts_and_the_prompt`, `test_by_default_the_services_start_in_the_calls_language`, `test_fixed_lines_and_spoken_lines_follow_the_chosen_language`, `test_tts.py::test_sarvam_v4_flash_voice_uses_its_model_with_the_agents_pitch_and_speed` | PROVEN | Open (work log): fixed lines written into the flow stay in the main language. |
| 18 | A failed switch shows a visible, recoverable error | `test_a_failed_switch_is_reported_and_a_switch_to_another_language_recovers`, `test_a_failed_switch_is_reported_and_choosing_it_again_retries`, `activity.test.tsx` "a language switch that failed is a visible error line…" (new) | PROVEN | |

#### Setup

| # | Bullet | Tests | Rating | Why |
|---|---|---|---|---|
| 19 | The prompt can be typed by hand | `builder.test.ts` "describing an agent creates it, stores the conversation and fills in what's known"; `flow/ops.test.ts` "editing a step keeps its id, and an emptied optional field is removed" | PROVEN | |
| 20 | Templates fill in the expected defaults | `agent-templates.test.ts` "the brief's eight templates, each with an agent type and a starting description", "no template invents prices, hours or numbers" | PARTLY | The template data is tested. The click that copies it into the form runs only in the browser (checked by hand, from the work log). |
| 21 | The dashboard AI asks for what is missing | `builder.test.ts` "the next turn is told what's critical and missing (with why)…", "it needs the critical requirements, and says which are missing", "the discovery prompt asks one question at a time…" | PARTLY | What the AI is told is proven; its real questions are not (model stubbed). |
| 22 | Information already given is not asked again | same first test (a given business name is not listed missing); "the discovery prompt…" (rule "Never ask about something the user already told you") | PARTLY | Same. |
| 23 | The simple flow can be edited | `flow/phases.test.ts` "simple edits on the shared workflow" (17 tests) | PROVEN | |
| 24 | The detailed flow still works | `flow/ops.test.ts` "flow editing" and "flow problems" (11 tests); `agents.test.ts` "a valid edit is saved with its layout…", "a flow with problems is saved…", "an invalid flow is refused and nothing changes" | PROVEN | |
| 25 | Both views agree | `phases.test.ts` "a change in the detailed editor shows in the simple view", "a step moves along a plain line and the detailed flow shows the new order", "renaming and rewording a step is the detailed editor's own operation" | PROVEN | |
| 26 | Settings save and come back correctly | `agents.test.ts` "voice and languages are saved into the draft and audited", "speech delivery is saved with the voice…", "the call time limit and human handoff are saved into the draft and validated on the server"; `approval.test.ts` "edits after approval start a new draft; … a restored version keeps its tests" | PROVEN | |

#### Improvement

| # | Bullet | Tests | Rating | Why |
|---|---|---|---|---|
| 27 | Finished calls are analysed | `improvements.test.ts` "a phone call's end is answered first; the analysis runs after it…", "an ended call is analysed once…" | PROVEN | By design, test calls are analysed only from their page's button. The AI's answer is stubbed. |
| 28 | Recommendations show evidence | "an issue in 2 calls is an early signal; in 3, a recommendation with the exact change" (the 3 calls and a quote) | PROVEN | |
| 29 | Nothing published changes without approval | "approving puts the change in a new draft version; the approved version stays exactly as it was"; `agents.test.ts` "an approved version can't be changed (database trigger)" | PROVEN | |
| 30 | Approval makes a new version | same; "two approvals at once make one new version" | PROVEN | |
| 31 | Rollback restores the previous version | `approval.test.ts` "a version approved while online goes in use for new calls, and an earlier one can be put back" | PROVEN | |

#### Handoff

| # | Bullet | Tests | Rating | Why |
|---|---|---|---|---|
| 32 | Handoff can be switched off | `agents.test.ts` "the call time limit and human handoff are saved…"; `test_handoff.py::test_without_handoff_no_transfer_is_offered_and_the_handoff_step_takes_the_fallback` | PROVEN | |
| 33 | Switched-off handoff is never offered | `test_without_handoff_no_transfer_is_offered…`, `test_clarify.py::test_the_way_out_to_a_person_is_offered_only_while_one_can_take_the_call`, `test_an_escalation_says_no_one_can_take_over_while_no_one_can`, `test_a_switched_off_handoff_with_a_fallback_offers_that_alternative_at_its_step_and_when_asked` | PROVEN | The transfer function is not given to the AI at all. |
| 34 | No one available: the fallback is used | `test_outside_the_teams_hours_the_fallback_is_offered_and_no_transfer_is_attempted`, `test_a_failed_transfer_says_so_offers_the_fallback_and_is_never_tried_again`, `test_no_answer_within_the_wait_is_a_failure` | PROVEN | |
| 35 | Success is confirmed only after the phone system confirms | `test_a_transfer_is_confirmed_only_after_the_seam_reports_success`, `test_a_success_that_comes_after_the_call_ended_is_neither_recorded_nor_confirmed` | PARTLY | Proven with a fake phone system. No real one exists yet. |
| 36 | Failed transfers never claim success | `test_a_failed_transfer_says_so…`, `test_no_telephony_is_the_default_seam`; `quality.test.ts` "handoff: worked, failed, or ended before the transfer finished" | PROVEN | Today every transfer fails this way, by design. |

#### Duration and analytics

| # | Bullet | Tests | Rating | Why |
|---|---|---|---|---|
| 37 | The time limit is enforced by the runtime | `test_ending.py`: `test_the_caller_is_warned_then_the_call_is_ended_at_the_limit_by_code`, `test_a_reconnect_gets_only_the_time_left_from_the_calls_recorded_start`, `test_with_no_one_on_the_line_the_limit_still_warns_and_ends_the_running_call`; `test_bot.py::test_a_client_that_connects_but_never_says_its_ready_is_still_ended_at_the_limit` | PROVEN | |
| 38 | Warnings are delivered where set | `test_the_caller_is_warned_then_the_call_is_ended_at_the_limit_by_code` (event and one reply), `test_the_warning_goes_into_one_reply_in_the_calls_language`, `test_a_limit_without_a_warning_just_ends` | PARTLY | The warning event and the instruction are proven. The words the caller hears come from the AI (stubbed). |
| 39 | Ending a call is safe to repeat | `test_the_limit_the_caller_hanging_up_and_the_flows_ending_end_the_call_once`, `test_a_call_already_ending_keeps_its_reason_and_says_no_second_goodbye`, `test_the_hang_up_seam_ends_the_pipeline_once`; `calls.test.ts` "a call's start and end make one record…" (second end refused) | PROVEN | |
| 40 | Analytics match the database | `analytics.test.ts` "quality pass rates and the technical counts equal what the workspace's stored calls hold", "the brief's metrics, from how each call went", "the period, the agent and the workspace scope what's counted" | PROVEN | |
| 41 | Date and campaign filters work | "filters come from the URL: each is checked…", "the period, the agent and the workspace scope what's counted", "days and hours are India time…" | PARTLY | Date filters proven. **Campaign filters are not built**: there are no campaigns without outbound calling. |
| 42 | Charts open the right calls | "the call list and the analytics count the same calls for each filter, in the workspace only" | PROVEN | |
| 43 | Empty data shows correctly | "with no calls there's nothing to measure", "with no calls the quality rates and technical counts are empty, not zero rates", `charts.test.tsx` "one call still in progress: each empty panel says so…" (new) | PROVEN | The whole-page "No calls match" box was checked only in the browser (from the work log). |

---

## 9. What is not finished, and why

| Item | Why |
|---|---|
| Real call transfers | No phone provider chosen yet (Exotel or Plivo). The transfer code waits behind a slot (`Transfer`); today it always fails honestly. |
| Customer memory (brief 9.4) | Needs the caller's phone number, which needs a phone provider. |
| Campaign insights and campaign scheduling (brief 9.6) | No campaigns exist without outbound calling. Campaign filters in analytics are missing for the same reason. |
| Provider fallback and resilience (brief 9.5) | Only reported, not built. There is no second provider to switch to, no record of provider health, and the Sonex stream reopens with no attempt limit. |
| Barge-in counts | Not recorded: the runtime does not report interruptions as events. Said so on the analytics page. |
| STT and voice failure rates, phone line failures | Not recorded. Said so on the analytics page. |
| Live checks | Nothing was tried on a live call, a phone line or a real AI model. How anything sounds was not judged. |
| 300 ms acknowledgement after barge-in | No setting exists; it is an optional instruction to the AI (matrix row 8). |
| Fixed lines in other languages | Lines written into the flow stay in the main language; needs per-language lines in the spec (work log). |
| Listening-sound extras | No phrase library or style per business, no saved voice presets apart from agents, no male/female filter (work log). |
| Simple flow phase names | Fixed; renaming needs a spec change (work log). |
| Old calls | Calls recorded before a fix keep their old outcomes and events (work log, Phase 5 review finding 8). |
| Quality drill-down | Analytics cannot link from a check to its calls; the call list cannot filter by events (verified, code comment in `analytics/sections.tsx`). |
| Retention for quiet workspaces | A workspace that takes no calls keeps expired records until its next call (work log). |
| Unclear-speech thresholds, pace baselines | Not tuned on real calls (work log). |
| Small known defects (work log) | Language picker says "English" where events say "Indian English"; a stored design missing `languages.secondary` breaks two pages; an empty pronunciation row stays on screen until reload; bad speech values show raw error text; server save errors show in the status line, not by the field; setup progress placeholder 15 px short on narrow desktops. |
| Not checked in a browser (work log) | Builder chat and Generate (they cost credits); saving onto an approved version; a screen reader; running test scenarios (they cost credits). |
| Checkpoint E | "The brief's section 24 works end to end; review with the founder" is still open in the log. |

---

## 10. Compromises made

| Compromise | Effect | When to revisit |
|---|---|---|
| Barge-in acknowledgement is an AI instruction, not a played clip | No timing guarantee; the AI may skip it. | If callers find recoveries abrupt. |
| Listening sounds are plain audio sent straight to the output | Pipecat does not count them as the agent speaking, so they never trigger barge-in logic. Depends on Pipecat 1.15 behaviour (verified in `voice/speech.py`). | On a Pipecat upgrade. |
| Transfer behind a slot with "no phone line" as default | Handoff is complete in logic but cannot connect anyone. | When Exotel or Plivo is chosen. |
| Analysis piggybacks the quality rubric on the same AI request | One model call per call, not two. | If the rubric grows. |
| Recommendations need 3 calls showing the same problem | Fewer, firmer suggestions; slow on small volumes. | After real call volume. |
| Retention is purged as calls end, not daily | Quiet workspaces keep old records longer. | With the deployment setup. |
| Rate limit windows are clock hours | A burst across the hour can use up to twice the limit. | If abused. |
| AI context capped at 120,000 characters | Very long calls may lose early context (verified, `voice/pipeline.py`). | When calls get long. |

---

## 11. Performance and latency

No live speed was measured, by your instruction. There are no figures here.

The analytics page's technical section shows the typical (P50) and slow-end (P95) times per caller turn from real calls once they exist: speech to text, the AI's first word, the voice's first audio, and the total until the caller hears the reply. Those numbers come only from recorded calls; none were taken for this report.

---

## 12. How to turn on and set up the new features

All settings are per agent and saved into its draft. A change goes live only after the draft is approved (and, for an online agent, deployed).

| Feature | Where | How |
|---|---|---|
| Templates | Agents, New agent | Pick a template; it fills in the description, which you can edit. Or write your own. |
| Requirements | Agent, Builder | Fill the form beside the chat (hours, time zone, FAQs, handoff contact, longest call). Generate needs the business, purpose and main language. |
| Simple or detailed flow | Agent, Flow | Switch views; both edit the same saved flow. |
| Listening sounds, pace, addressing callers, pronunciations | Agent, Voice, "Speech delivery" | Listening sounds are off until switched on; set "after N s of speech" and "at most every N s". Pace matching is on by default. |
| Call time limit | Agent, Voice, "Call length" | Set the longest call and when to warn. |
| Human handoff | Agent, Voice, "Human handoff" | Switch on, set destination, team hours, time zone, longest wait and fallback. Transfers will fail until a phone provider is connected. |
| Language choice on test calls | Agent, Test | Pick a language or leave "Agent decides". |
| Test scenarios from customer types | Agent, Test, "Add a test scenario" | Pick a customer type; edit; save. At most 20 per draft. |
| Post-call analysis | Automatic for phone calls; "Analyse" button on a test call's page | Needs the dashboard's AI set up: Claude if `ANTHROPIC_API_KEY` is set, otherwise Sarvam if `SARVAM_API_KEY` is set. `BUILDER_MODEL` can override the model (verified in `server/builder/model.ts`; names only). |
| Recommendations | Improvements | Approve (optionally edit the text), reject or snooze. Approval creates a new draft; then run tests and approve it on the Review page. |
| Follow-ups | Follow-ups | Staff mark each promise done or failed. Nothing is sent to customers automatically. |
| Analytics and call quality | Analytics; each call's page | Use the filter row; click any chart part to see its calls. |

Deploy order for any of these settings: runtime first, then dashboard (section 1).

## Telephony (Vobiz)

Built after this report's features, in three stages (tasks/todo.md 9.3), and tested only with a simulated Vobiz.

- **What it does:** each workspace connects its own Vobiz account (Settings > Phone line; token encrypted) and
  numbers; an agent answers on one number; it can also place calls ("Call a number" on the agent's Answer calls tab:
  owners and admins, consent required, 20 an hour per person). Calls stream to the voice runtime and run the same flow
  as a browser call. A transfer dials the agent's hand-off number and reports "answered" only when Vobiz says the
  person answered; a failed transfer brings the caller back to the agent, which says so and offers the fallback.
- **Setup:** `PUBLIC_BASE_URL` and `RUNTIME_PUBLIC_URL` in `.env`; migrations 0020/0021; once, as the superuser,
  `infra/postgres/route-phone-number.sql` (command in the README); deploy the runtime before the dashboard.
- **Not verified against real Vobiz:** callback signatures and query strings on these URLs, what a transfer does to
  the stream, the Dial callbacks' fields, the reconnect after a failed transfer, audio and latency. See todo 9.3.
