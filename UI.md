(NOTE: make sure you dont touch the backend functionality keep it untouched)
Build the front end of a SaaS dashboard called [BRAND] for managing "AI employees": voice agents
that make and answer phone calls for small businesses. Front end only, with realistic mock data
and working client-side interactions (tabs, filters, toggles, modals, drawers, form validation).
No real backend, telephony or payments.

STACK
[React + TypeScript + Vite, Tailwind CSS, shadcn/ui, lucide-react icons, Recharts, React Router.]
Keep all mock data in one typed module so a real API can replace it later.

DESIGN LANGUAGE
- Light theme with a working dark-mode toggle. Page background very light gray; content in white
  cards with 1px light-gray borders, 12px radius, minimal shadow.
- Primary colour violet (#6D28D9 range): primary buttons, active tab underline, toggles, links,
  selected-card outline with a pale lavender fill.
- Black for the selected option in segmented controls and for icon tiles on Home.
- Status colours: green = qualified/done/live, amber = warning/no response/low balance,
  blue = interested/pending, red tint = destructive.
- Every page starts with: small rounded icon tile, page title, one-line gray subtitle, and
  page-level actions right-aligned on the same row.
- Card pattern: header row (title + small "i" tooltip icon on the left, controls on the right),
  then rows separated by hairlines.
- Chips for statuses and filters, underline tabs, pill-shaped segmented controls.
- Monospace for IDs, URLs and code. Currency [₹]. Dense but airy; 14px base text.
- Every list and table has a designed empty state (icon, title, one line, one button) and a
  skeleton loading state.

APP SHELL
1. Dismissible announcement bar across the very top (pale lavender, one line of text, two inline
   links, close X).
2. Fixed left sidebar, about 240px, gray background:
   - Logo.
   - Workspace switcher card (square initials avatar, business name, truncated email, chevron).
   - Search row with a ⌘K hint that opens a command palette.
   - Home
   - Group "AI EMPLOYEES": All employees (count, collapsible, nested list of agents with initial
     avatars), "+ Hire an employee".
   - Group "RESULTS": Leads, Conversations, Performance.
   - Group "CALLING": Campaigns, Instant leads, Incoming calls.
   - Group "WORKSPACE": Numbers & channels, Credits & billing, Settings, Developers.
   - Pinned to the bottom, outside the scrolling nav: a Credits card (label, large balance number
     that turns orange when low, "about N min", "+ Add credits" button).
   - Active item is a white pill with a subtle border and violet icon. Sidebar is collapsible.
3. Main area is a white rounded panel inset on the gray page with its own top bar:
   left = sidebar toggle + workspace name; right = live pill "● 0 on calls · 0.0/min",
   "Take the tour", help/docs icon, dark-mode icon, notification bell.
4. Floating, bottom-right: a dark onboarding pill (progress ring "3/6", "Step 4 of 6 · Add
   credits", "Do it →" button, minimise); a round support button that opens a feedback popover
   (5 emoji ratings + contact links); a round violet AI-assistant button that opens a right-side
   chat drawer (greeting, 3 suggestion chips, input with mic and send pinned at the bottom).

ROUTES AND PAGES

/ (Home)
Centered narrow column. Hero card with headline, one-line explanation, CTA button, and a row of
stepper chips (one done in green, three numbered to-do). Under it a blurred preview of the
analytics dashboard with a black pill overlay "Opens with your first real call". Then a heading
and a 3x2 grid of shortcut cards (black icon tile, title, one-line description).

/employees/new (Hire an employee)
Back link. Centered dark violet gradient card: heading "What should your AI employee do?", inline
language dropdown, "Natural spoken" checkbox, large textarea with an example placeholder,
"Templates" button bottom-left, mic + "Continue →" bottom-right. Inside the card, 3 selectable job
types: Instant (calls new leads in seconds), Bulk (works through a list), Inbound (answers
incoming calls). Below: a 3-column grid of ~14 industry template cards (image on top, icon badge,
title, description). Choosing a template fills the textarea.

/employees/:id (Employee detail) — the most important page
Header: avatar tile with status dot, name, status chip, meta line (role · job · voice · language ·
credits used). Right side: Live/Paused toggle, "View results" (primary), "Rehearse", "Test call",
"…" menu (Duplicate, Copy employee ID).
Draft banner (amber) shown whenever there are unpublished edits: message + "Apply to live calls"
(primary) and "Undo changes". Any edit on any tab sets the draft flag; Apply clears it and adds a
version-history entry.
Tabs: Overview, Answer calls, Call script, Training, Actions, Outcomes, Voice, Settings.

- Overview: left = "Going live · x of 3 done" checklist (each row has an action button) and an
  "About" card; right = "Quick actions" 2x2 button grid and a "What this employee does" card.
- Answer calls: 4 stat tiles; left card with inbound rules (call back missed callers toggle,
  opening hours segmented "Open 24/7 | Set hours", hand-off number + condition inputs with Save,
  greeting field); right column with Number card, callback queue card, Outcomes stacked bar with
  legend; then a full-width Call log table with search, Filters, column chooser, Export. Columns:
  Contact (name, channel chip, summary snippet, short ID), Outcome chip, captured fields,
  Talk time, Credits, When (sortable).
- Call script: left wide card = script title, counter "N steps · chars / 40,000", Copy/paste,
  an "OPENS WITH" greeting in large text, then numbered steps with bold titles and inline-editable
  paragraphs (hover reveals collapse / add / delete; steps can be added and removed).
  Right column = "Pre-call variables" chips card; a dark violet AI-assistant card (mic orb, text
  input, "Update script" button, three clickable example requests) that appends a mock edit to the
  script; a "How strictly it follows the script" 1–5 slider with a description that changes per
  value; a text-chat "Rehearse" panel with mock replies.
- Training: left = "Tell it something" textarea with image and mic buttons and a "Teach" button;
  "What it knows" list with counts, search and "All | Facts | Rules" filter, rows with Fact/Rule
  chip, text, category, edit and delete; "Where it struggled on real calls" items with the
  caller's question and "Teach the answer" / "Dismiss". Right = "Try it" question box and a tips
  card.
- Actions: master "API actions" toggle with an amber note when off; 3x2 grid of integration tiles
  (WhatsApp providers, Custom API, Google Calendar) each with a status; right = saved credentials.
- Outcomes: 4 outcome-definition cards (Qualified, Interested, Callback, Not interested) with
  "Edit wording"; "What to capture" field table with "+ Add field" (types: free text, date,
  choice chips); "Post-call webhooks" form (URL, trigger dropdown, Add) with list and empty state.
- Voice: left = primary-language select, "Also speaks" multi-select chips, ambient-sound toggle
  with playable options; right = voice library with search, 3 filter dropdowns, tier segmented
  "Any tier | Premium | Standard" with per-minute prices, and a 3-column grid of voice cards
  (code, tier chip, gender · language fit, description, Preview, "Use voice", 5-star rating).
  The selected voice has a violet outline and check.
- Settings: job type as 3 selectable cards (Instant / Bulk / Inbound); General rows (phone number,
  name and role with inline edit, employee ID with Copy); "On every call" (recording notice
  toggle, AI disclosure toggle, call time limit chips + seconds input, time-up message textarea
  with counter, "Say this and end" toggle + message); Advanced prompting toggle; Version history
  list; Danger zone (Rebuild, Archive) with confirmation dialogs.
- Test call modal: two options, "Talk here in the browser" and "Call my phone" (phone input +
  "Call me"), plus an amber strip showing cost per minute and minutes left.

/leads
4 compact stat tiles (Total, Qualified, Pending callback, Hot). Search, sort dropdown, view
switcher "Pipeline | List | Cards | Priority". Removable filter chips (channel, employee, source,
time, last contacted, outcome, hot only, group by). Summary line with count and credits used and
"Clear filters". Pipeline view = kanban columns grouped by interest level with internally
scrolling lead cards (avatar, name, number, captured-field chip, outcome chip, call count, time).
Implement Pipeline and List; Cards and Priority can reuse the same data.

/conversations
3 stat tiles. Filter card: search, 5 dropdowns, credits min–max, chip groups for Channel, Outcome,
Employee and Lead source, and a sort row. Table of all calls with column chooser and CSV export.
Clicking a row opens a call detail drawer (summary, transcript, captured fields, outcome).

/performance
Date range segmented control (7 / 30 / 90 days / Custom), employee and channel dropdowns,
"Issues only" checkbox, min-duration input. 4 tiles (Calls, Connect rate, Conversion, Avg call
length) then 3 tiles (Leads, Success rate, Credits used), each with a sub-label. Charts: daily
"Calls over time" bar chart; "Conversion funnel" horizontal bars with count and %; "Outcomes"
stacked bar with legend; "By channel" bars. All charts react to the filters.

/campaigns, /instant-leads, /incoming-calls
Campaigns: "Lists" and "+ New campaign" buttons, empty state. Instant leads: tabs Activity,
Analytics, Queue, Sources; a banner prompting to add an instant-lead employee; a 3-step explainer
card; "Connect a source". Incoming calls: status chip, a 3-item setup checklist, tabs Overview,
Calls, Messages, Missed callers, a "Who answers" list and a "Which number rings whom" mapping.

/numbers
"Choose a number" card: "Mobile | Landline" segmented control, digit search, radio list with
monthly price, "Load more", disabled "Next →" until a number is picked. Collapsible "Calls at
once" card on the right. Compliance bullet list at the bottom.

/billing and /billing/add
Billing: 4 tiles (balance with low-balance chip, spent 24h, spent 30d, last top-up); tabs
Overview, Statement, Billing details; "Spending by employee" with range control, mini-tiles and a
table with a share progress bar; right-hand "What calls cost" card with two tier prices and an
info box of billing rules.
Add credits: radio list of 5 packs with bonus credits in green and talk-time minutes that
recalculate when switching "Standard | Premium"; custom amount input with min/max validation
message; live "Total with tax" and a Continue button that is disabled when invalid.

/settings
Tabs: General (business name and default language with Save; smart follow-ups toggle;
notification matrix with Bell and Pop-up toggle columns; daily email and instant alert toggles;
live pop-up toggle with "Pause: 1 hour | Rest of today"), Account & security, Remembered callers
(table), Do-not-call list (table with add), Credentials, Privacy & data (consent log, CSV export).

/developers
Tabs: Overview, API keys, Webhooks, API activity. Overview = 3 numbered getting-started rows with
right-aligned buttons, a dark Quickstart code block with "cURL | Node | Python" tabs and Copy, and
a right column with Base URL + Copy, an "At a glance" 2x2 stat grid and a docs link list.

PRODUCT TOUR
"Take the tour" starts an 8-step coach-mark tour: dim the page, spotlight the target element, show
a popover with "n of 8", a Done/To-do chip, a dash progress indicator, title, body, "Next →",
"Back" and "Skip tour".

MOCK DATA
One workspace ([a dental clinic]), one agent ([name], role "Clinic Receptionist", Inbound,
status Ready with unpublished changes), 8 calls from today (4 Qualified, 4 No response; 5–150s
talk time; 3–17 credits each), 8 leads, 3 facts + 3 rules, a 4-step script, ~20 voices across two
price tiers, 50 purchasable phone numbers, credit balance 2 (low). All stats, charts and tables
must derive from the same mock data so numbers agree across pages.

QUALITY BAR
- Responsive down to 1024px; sidebar collapses to icons below 1280px.
- Keyboard accessible: focus rings, Esc closes modals/drawers, labelled inputs, aria on toggles
  and tabs.
- No lorem ipsum; write short, plain, friendly microcopy of your own.
- Build the shell and the employee detail page first, then Leads, Conversations, Performance,
  Billing, then the rest.