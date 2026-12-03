// The setup steps every agent goes through, and which are done, derived from the agent as it is (the
// builder's requirements, the draft and its approval problems), never from a stored "current step".

export const SETUP_STEPS = [
  { id: "describe", label: "Describe", path: "builder" },
  { id: "questions", label: "Questions", path: "builder" },
  { id: "flow", label: "Call flow", path: "flow" },
  { id: "voice", label: "Voice", path: "voice" },
  { id: "test", label: "Test", path: "test" },
  { id: "review", label: "Review", path: "review" },
] as const;
export type SetupStepId = (typeof SETUP_STEPS)[number]["id"];

/** The three steps of making an agent, on /agents/new. Once it's made, they count as done above. */
export const CREATION_STEPS: { id: SetupStepId; label: string }[] = [
  { id: "describe", label: "Describe" },
  { id: "questions", label: "Questions" },
  { id: "review", label: "Review and create" },
];

export type SetupState = {
  /** The builder conversation exists (it starts with the description). */
  described: boolean;
  /** Critical requirements still missing or wrong; null when the agent has no builder conversation. */
  blockers: number | null;
  designed: boolean;
  /** Where the draft's approval problems are (ApprovalPart). */
  problemParts: string[];
  approved: boolean;
};

export function setupDone(s: SetupState): Record<SetupStepId, boolean> {
  const fine = (part: string) => s.designed && !s.problemParts.includes(part);
  return {
    describe: s.described || s.designed,
    // An agent with a design has had its questions, whatever its AI builder conversation still lacks.
    questions: s.designed || s.blockers === 0,
    flow: fine("flow"),
    voice: fine("voice"),
    test: s.approved, // whether anyone ran a test isn't recorded, so it's ticked with Review
    review: s.approved,
  };
}
