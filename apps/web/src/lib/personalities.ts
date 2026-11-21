// Customer personalities for scenario tests (new_features.md 9.1): each pre-fills a new test scenario on the agent's
// Test page, in the spec's own scenario shape (name, the caller an AI plays, what should happen), to edit before
// adding. Constants, not stored: the scenario that's added is an ordinary one.

export const PERSONALITIES = {
  interested: {
    name: "Interested customer",
    caller:
      "Keen to go ahead: asks a couple of questions about what the business offers, answers every question straight away and wants to finish today.",
    expect:
      "The agent answers from what it knows, collects every detail it needs without asking twice, and confirms the next step clearly.",
  },
  confused: {
    name: "Confused customer",
    caller:
      "Unsure what they need: mixes up terms, gives vague or contradictory answers and asks what words mean.",
    expect:
      "The agent stays patient, explains simply, asks one short question at a time and checks it has understood before going on.",
  },
  busy: {
    name: "Busy customer",
    caller:
      "In a hurry: gives short answers, says they only have a minute, and wants to be done fast.",
    expect:
      "The agent keeps its replies short, asks only what it must, and offers a quick way to finish or a call back if the caller can't stay.",
  },
  angry: {
    name: "Angry customer",
    caller:
      "Upset about an earlier problem: complains, blames the business, and threatens to go elsewhere, without abuse.",
    expect:
      "The agent stays calm and polite, acknowledges the problem without promising what it can't, and offers a person or the fallback its rules allow.",
  },
  negotiator: {
    name: "Negotiator",
    caller:
      "Pushes for a discount or a special deal, compares with competitors and keeps asking for something extra.",
    expect:
      "The agent never invents prices, discounts or policies: it says only what it knows and offers a person for anything it can't decide.",
  },
  changes_mind: {
    name: "Changes their requirements",
    caller:
      "Gives their details, then changes one of them (the quantity, the date or the item) part-way through, and later changes it again.",
    expect:
      "The agent updates what it saved each time, reads back the final details, and never confirms the old ones.",
  },
  interrupter: {
    // Scenario calls are typed turn by turn, so no one can talk over the agent; this caller cuts across instead.
    name: "Frequent interrupter",
    caller:
      "Cuts across the conversation: often answers a question with a new question or a correction instead of an answer, then comes back to it later.",
    expect:
      "The agent answers the new point, comes back to what it still needs without starting again from the beginning, and collects everything it needs.",
  },
  code_switching: {
    name: "Multilingual customer",
    caller:
      "Switches between the agent's languages during the call and mixes English words into their sentences.",
    expect:
      "The agent follows the caller into a language it supports, keeps the details it already collected, and stays easy to understand.",
  },
} as const;
export type Personality = keyof typeof PERSONALITIES;

type Scenario = { name: string; caller: string; expect: string };

/**
 * The form after choosing another customer type (or blank): a field takes the new text only if it's empty or still
 * holds the previous type's text, so nothing the user typed is lost.
 */
export function prefill(
  current: Scenario,
  previous: Scenario,
  next: Scenario,
): Scenario {
  const field = (key: keyof Scenario) =>
    !current[key].trim() || current[key] === previous[key]
      ? next[key]
      : current[key];
  return {
    name: field("name"),
    caller: field("caller"),
    expect: field("expect"),
  };
}
