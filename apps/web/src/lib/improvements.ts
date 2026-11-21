// Labels for the Improvement Center and follow-ups (src/server/improvements/), shared with the browser.

/** What can go wrong on a call, for the Improvement Center (src/server/improvements/). */
export const ISSUE_KINDS = {
  misunderstanding: "Misunderstood the caller",
  missed_opportunity: "Missed opportunity",
  wrong_answer: "Wrong or incomplete answer",
  missing_knowledge: "Missing FAQ or knowledge",
  repeated_question: "Unnecessary or repeated question",
  language_problem: "Language or pronunciation problem",
  tool_failure: "Failed or missing tool run",
} as const;
export type IssueKind = keyof typeof ISSUE_KINDS;

/** What the agent promised to do after the call (9.3). */
export const COMMITMENT_TYPES = {
  quotation: "Send a quotation",
  whatsapp: "Send information on WhatsApp",
  callback: "Call back",
  appointment: "Arrange an appointment",
  notify_salesperson: "Notify a salesperson",
  other: "Other",
} as const;
export type CommitmentType = keyof typeof COMMITMENT_TYPES;

/** A follow-up's status, in words. */
export const COMMITMENT_STATUS = {
  open: "To do",
  done: "Done",
  failed: "Failed",
} as const;

/** Said wherever follow-ups are shown: no backend carries them out yet (9.3). */
export const NOTHING_AUTOMATIC =
  "Nothing is sent or done automatically yet: these are the agent's promises, found after each call, for your team to carry out and mark.";
