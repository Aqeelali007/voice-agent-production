// The setup steps every agent goes through, and which are done, derived from the agent as it is (the
// builder's requirements, the draft and its approval problems), never from a stored "current step".

export const SETUP_STEPS = [
  { id: "describe", label: "Describe", path: "builder" },
  { id: "questions", label: "Questions", path: "builder" },
  { id: "flow", label: "Call flow", path: "flow/simple" },
  { id: "voice", label: "Voice", path: "voice" },
  { id: "test", label: "Test", path: "test" },
  { id: "review", label: "Review", path: "review" },
] as const;
export type SetupStepId = (typeof SETUP_STEPS)[number]["id"];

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
    questions: s.blockers === null ? s.designed : s.blockers === 0,
    flow: fine("flow"),
    voice: fine("voice"),
    test: fine("tests"),
    review: s.approved,
  };
}
