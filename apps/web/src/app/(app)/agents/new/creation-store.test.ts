import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  createAgentAction,
  type CreationReply,
  creationStateAction,
  generateAgentAction,
  savePromptAction,
  saveProgressAction,
} from "@/app/(app)/agents/new/actions";
import {
  type Answer,
  answerIn,
  CANT_CHECK,
  canUse,
  CHECK_AGAIN,
  CHECK_MS,
  createCreation,
  DECIDE_FIRST,
  hasUnsaved,
  inputsIn,
  LEFT,
  LEFT_FIRST,
  MAYBE_USED,
  NEWER,
  NOT_USED,
  NOT_YET,
  OFFLINE,
  PAUSE_MS,
  problemIn,
  promptIn,
  REPLY_MS,
  RETRY_MS,
  saveStatus,
  START_MS,
  STUCK,
  textOf,
} from "@/app/(app)/agents/new/creation-store";
import {
  NOT_TAKEN,
  SIGNED_OUT,
  UPDATED,
} from "@/app/(app)/agents/new/request-error";
import { LONGEST_ANSWER, LONGEST_PROMPT } from "@/lib/creation";
import type { CreationInputs, CreationState } from "@/server/creation/creation";

// What the page sends and when, with the actions simulated. `server` is the saved state, and a simulated
// request is refused as out of date just as a real one is. The whole journey with the real actions is in
// new-agent.test.tsx.
vi.mock("@/app/(app)/agents/new/actions", () => ({
  creationStateAction: vi.fn(),
  generateAgentAction: vi.fn(),
  saveProgressAction: vi.fn(),
  savePromptAction: vi.fn(),
  createAgentAction: vi.fn(),
}));

type At<S> = Extract<CreationState, { stage: S }>;

const ID = "11111111-1111-4111-8111-111111111111";
const AI = "## Role\nYou take cake orders.";
const text = (value: string, options: string[] = []): Answer => ({
  skipped: false,
  options,
  text: value,
});
const CAKES: CreationInputs = {
  type: null,
  description: "We sell cakes.",
  language: null,
};
const SKIPPED: Answer = { skipped: true, options: [], text: "" };
const question = (id: string, options: string[] = []) => ({
  id,
  topic: "policies" as const,
  question: `About ${id}?`,
  multiple: false,
  options,
});

const questions = (over: Partial<At<"questions">> = {}): CreationState => ({
  stage: "questions",
  revision: 2,
  position: 1,
  questions: [question("hours"), question("pay", ["Cash", "Card"])],
  answers: {},
  ...over,
});
const review = (over: Partial<At<"review">> = {}) =>
  ({
    stage: "review",
    revision: 5,
    position: 3,
    spec: {},
    prompt: AI,
    aiPrompt: AI,
    edited: false,
    answersChanged: false,
    unanswered: [],
    problems: [],
    ...over,
  }) as CreationState;
const prompt = (over: Partial<At<"prompt">> = {}): CreationState => ({
  stage: "prompt",
  revision: 3,
  inputs: CAKES,
  error: null,
  ...over,
});
const generating = (
  revision = 1,
  inputs: CreationInputs = CAKES,
): CreationState => ({ stage: "generating", revision, inputs });

let server: CreationState;
const rev = (state = server) => ("revision" in state ? state.revision : 0);

/** A save as the server does it: refused if it's out of date, or else it makes `next` the saved state. */
function saves(seen: { revision: number }, next: CreationState): CreationReply {
  if (seen.revision !== rev())
    return { state: server, error: "Out of date.", outdated: true };
  server = { ...next, revision: rev() + 1 } as CreationState;
  return { state: server };
}

/** A promise settled by hand. */
function held<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const failed = () => Promise.reject(new TypeError("Failed to fetch"));
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function open(state: CreationState) {
  server = state;
  return createCreation(ID, state);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.mocked(creationStateAction).mockImplementation(async () => server);
  vi.mocked(saveProgressAction).mockImplementation(async (input) => {
    const now = server as At<"questions">;
    const answers = { ...now.answers, ...input.answers };
    const count = now.questions?.length ?? 2;
    return saves(
      input,
      input.position === 0
        ? prompt()
        : input.position > count
          ? review()
          : now.stage === "questions"
            ? { ...now, position: input.position, answers }
            : questions({ position: input.position }),
    );
  });
  vi.mocked(savePromptAction).mockImplementation(async (input) =>
    saves(
      input,
      review({ prompt: input.prompt ?? AI, edited: input.prompt !== null }),
    ),
  );
  vi.mocked(generateAgentAction).mockImplementation(async (input) => {
    const { type, description, language } = input;
    if (server.stage === "generating") return { state: server }; // joins it
    const inputs = { type, description: description.trim(), language };
    return saves(input, generating(0, inputs));
  });
  vi.mocked(createAgentAction).mockImplementation(async (input) => {
    const { error } = saves(input, server);
    if (error) return { state: server, error, outdated: true };
    server = { stage: "created", agentId: "agent-1" };
    return { state: server };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("saving", () => {
  test("typing is saved once, after a pause, with the latest text", async () => {
    const creation = open(review());
    for (const typed of ["A", "AB", "ABC "]) {
      creation.edit("prompt", typed);
      await pass(PAUSE_MS - 1);
    }
    expect(savePromptAction).not.toHaveBeenCalled();
    expect(saveStatus(creation.getState())).toBe("Saving…");

    await pass(1);
    expect(savePromptAction).toHaveBeenCalledExactlyOnceWith({
      sessionId: ID,
      revision: 5,
      prompt: "ABC",
    });
    // What was typed stays as it was typed, space and all.
    expect(promptIn(creation.getState())).toBe("ABC ");
    expect(saveStatus(creation.getState())).toBe("Saved");
    expect(hasUnsaved(creation.getState())).toBe(false);
  });

  test("a chosen option is saved right away, with the typed text", async () => {
    const creation = open(questions({ position: 2 }));
    creation.edit("answer:pay", text("On delivery"));
    creation.edit("answer:pay", text("On delivery", ["Cash"]), true);
    await pass(0);
    expect(saveProgressAction).toHaveBeenCalledExactlyOnceWith({
      sessionId: ID,
      revision: 2,
      position: 2,
      answers: { pay: text("On delivery", ["Cash"]) },
    });
    await pass(PAUSE_MS * 2);
    expect(saveProgressAction).toHaveBeenCalledOnce();
  });

  test("what's typed during a save stays, and is saved next with the new revision", async () => {
    const creation = open(review());
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "First");
    await pass(PAUSE_MS);
    creation.edit("prompt", "First, then");
    await pass(PAUSE_MS);
    creation.edit("prompt", "First, then more");
    await pass(PAUSE_MS);
    expect(savePromptAction).toHaveBeenCalledOnce(); // one at a time

    server = review({ revision: 6, prompt: "First", edited: true });
    slow.resolve({ state: server });
    await pass(0);
    expect(promptIn(creation.getState())).toBe("First, then more");
    expect(savePromptAction).toHaveBeenCalledTimes(2); // the two waiting edits are one save
    expect(savePromptAction).toHaveBeenLastCalledWith({
      sessionId: ID,
      revision: 6,
      prompt: "First, then more",
    });
    expect(creation.getState().aside).toEqual([]);
    expect(saveStatus(creation.getState())).toBe("Saved");
  });

  test("typing back to the old text during a save isn't mistaken for saved", async () => {
    const creation = open(review());
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "Changed");
    await pass(PAUSE_MS);
    creation.edit("prompt", AI);
    server = review({ revision: 6, prompt: "Changed", edited: true });
    slow.resolve({ state: server });
    await pass(0);
    expect(promptIn(creation.getState())).toBe(AI);
    await pass(PAUSE_MS);
    expect(savePromptAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ revision: 6, prompt: AI }),
    );
  });

  test("a refused save keeps the text, shows why, and isn't repeated", async () => {
    const creation = open(review());
    vi.mocked(savePromptAction).mockResolvedValueOnce({
      state: server,
      error: "That can't be changed at this step.",
    });
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS + RETRY_MS * 3);
    expect(savePromptAction).toHaveBeenCalledOnce();
    expect(promptIn(creation.getState())).toBe("Mine");
    expect(saveStatus(creation.getState())).toBe(
      "That can't be changed at this step.",
    );
    expect(hasUnsaved(creation.getState())).toBe(true);
  });

  test("an empty or too-long prompt and a too-long answer are kept but never sent", async () => {
    const creation = open(review());
    creation.edit("prompt", "x".repeat(LONGEST_PROMPT + 1));
    await pass(PAUSE_MS);
    expect(saveStatus(creation.getState())).toBe(
      "Keep the prompt to 12,000 characters or fewer.",
    );
    creation.edit("prompt", "  ");
    await pass(PAUSE_MS);
    expect(saveStatus(creation.getState())).toBe("The prompt can't be empty.");
    await creation.create();
    expect(creation.getState().error).toBe("The prompt can't be empty.");
    expect(savePromptAction).not.toHaveBeenCalled();
    expect(createAgentAction).not.toHaveBeenCalled();

    creation.edit("prompt", "x".repeat(LONGEST_PROMPT));
    await pass(PAUSE_MS);
    expect(saveStatus(creation.getState())).toBe("Saved");

    const asking = open(questions());
    const long = "x".repeat(LONGEST_ANSWER + 1);
    asking.edit("answer:hours", text(long));
    await asking.next();
    expect(saveProgressAction).not.toHaveBeenCalled();
    expect(asking.getState().error).toBe(
      "An answer can have up to 1,000 characters.",
    );
    expect(answerIn(asking.getState(), "hours").text).toBe(long);
  });

  test("Create also stops when the AI's own prompt is too long", async () => {
    const creation = open(review({ prompt: "x".repeat(LONGEST_PROMPT + 1) }));
    await creation.create();
    expect(creation.getState().error).toContain("12,000");
    expect(createAgentAction).not.toHaveBeenCalled();
  });
});

describe("moving between steps", () => {
  test("Next right after typing saves the answer, then moves; a double click sends each once", async () => {
    const creation = open(questions());
    creation.edit("answer:hours", text("9 to 6"));
    await Promise.all([creation.next(), creation.next()]);
    expect(saveProgressAction).toHaveBeenCalledTimes(2);
    expect(saveProgressAction).toHaveBeenNthCalledWith(1, {
      sessionId: ID,
      revision: 2,
      position: 1,
      answers: { hours: text("9 to 6") },
    });
    expect(saveProgressAction).toHaveBeenNthCalledWith(2, {
      sessionId: ID,
      revision: 3,
      position: 2,
    });
    await pass(PAUSE_MS * 2);
    expect(saveProgressAction).toHaveBeenCalledTimes(2);
  });

  test("Next needs an option or text, but Previous doesn't", async () => {
    const creation = open(
      questions({ position: 2, answers: { hours: text("9") } }),
    );
    await creation.next();
    creation.edit("answer:pay", text("  "));
    await creation.next();
    expect(creation.getState().server).toMatchObject({ position: 2 });
    await creation.back();
    expect(creation.getState().server).toMatchObject({ position: 1 });
  });

  test("Skip clears the answer, and the question can still be answered later", async () => {
    const creation = open(questions());
    creation.edit("answer:hours", text("9 to 6"));
    await creation.skip();
    expect(server).toMatchObject({ position: 2, answers: { hours: SKIPPED } });
    await creation.back();
    expect(answerIn(creation.getState(), "hours")).toEqual(SKIPPED);
    creation.edit("answer:hours", text("10 to 5"));
    await creation.next();
    expect(server).toMatchObject({ answers: { hours: text("10 to 5") } });
  });

  test("if the answer can't be saved, it stays on the question with the answer", async () => {
    const creation = open(questions());
    vi.mocked(saveProgressAction).mockResolvedValueOnce({ error: "No." });
    creation.edit("answer:hours", text("9 to 6"));
    await creation.next();
    expect(saveProgressAction).toHaveBeenCalledOnce();
    expect(creation.getState()).toMatchObject({
      error: "No.",
      acting: null,
      server: { position: 1 },
    });
    expect(answerIn(creation.getState(), "hours").text).toBe("9 to 6");
  });

  test("going back from the review saves the prompt edit first, and stops if that fails", async () => {
    const creation = open(review());
    creation.edit("prompt", "Mine");
    vi.mocked(savePromptAction).mockResolvedValueOnce({ error: "No." });
    await creation.back();
    expect(saveProgressAction).not.toHaveBeenCalled();
    expect(promptIn(creation.getState())).toBe("Mine");

    await creation.back();
    expect(savePromptAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: "Mine" }),
    );
    expect(saveProgressAction).toHaveBeenCalledExactlyOnceWith({
      sessionId: ID,
      revision: 6,
      position: 2,
    });
  });
});

describe("Restore and Create", () => {
  test("Create right after typing saves the prompt first; a double click creates once", async () => {
    const creation = open(review());
    creation.edit("prompt", "Mine");
    await Promise.all([creation.create(), creation.create()]);
    expect(savePromptAction).toHaveBeenCalledOnce();
    expect(createAgentAction).toHaveBeenCalledExactlyOnceWith({
      sessionId: ID,
      revision: 6,
    });
    expect(creation.getState().server).toEqual({
      stage: "created",
      agentId: "agent-1",
    });
  });

  test("Create waits for a save that's under way, and stops if it fails", async () => {
    const creation = open(review());
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    vi.mocked(savePromptAction).mockResolvedValueOnce({ error: "No." });
    const creating = creation.create();
    await pass(0);
    expect(createAgentAction).not.toHaveBeenCalled();
    slow.resolve({ error: "No." });
    await creating;
    expect(createAgentAction).not.toHaveBeenCalled();
    expect(creation.getState().error).toBe("No.");
    expect(promptIn(creation.getState())).toBe("Mine");
  });

  test("Restore waits for a save that's under way, replaces the edit, and is sent once", async () => {
    const creation = open(review());
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    creation.edit("prompt", "Mine, longer");
    const restoring = [creation.restore(), creation.restore()];
    await pass(0);
    expect(savePromptAction).toHaveBeenCalledOnce();
    server = review({ revision: 6, prompt: "Mine", edited: true });
    slow.resolve({ state: server });
    await Promise.all(restoring);
    await pass(PAUSE_MS * 2);
    expect(savePromptAction).toHaveBeenCalledTimes(2);
    expect(savePromptAction).toHaveBeenLastCalledWith({
      sessionId: ID,
      revision: 6,
      prompt: null,
    });
    expect(promptIn(creation.getState())).toBe(AI);
    expect(hasUnsaved(creation.getState())).toBe(false);
  });

  test("a failed Restore keeps the edit", async () => {
    const creation = open(review());
    creation.edit("prompt", "Mine");
    vi.mocked(savePromptAction).mockResolvedValueOnce({ error: "No." });
    expect(await creation.restore()).toBe("No.");
    expect(promptIn(creation.getState())).toBe("Mine");
    await pass(PAUSE_MS);
    expect(server).toMatchObject({ prompt: "Mine" });
  });

  test("a prompt rebuilt from a changed answer shows, unless there's an edit", async () => {
    const creation = open(questions({ position: 2, answers: {} }));
    vi.mocked(saveProgressAction).mockImplementation(async (input) =>
      saves(
        input,
        input.answers
          ? questions({ position: 2, answers: input.answers })
          : review({ prompt: `${AI} Card only.` }),
      ),
    );
    creation.edit("answer:pay", text("", ["Card"]), true);
    await creation.next();
    expect(promptIn(creation.getState())).toBe(`${AI} Card only.`);
  });
});

describe("when a request fails and its result isn't known", () => {
  test("a save that did arrive isn't sent again", async () => {
    const creation = open(review());
    vi.mocked(savePromptAction).mockImplementationOnce((input) => {
      saves(input, review({ prompt: "Mine", edited: true }));
      return failed();
    });
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS + RETRY_MS * 2);
    expect(savePromptAction).toHaveBeenCalledOnce();
    expect(creationStateAction).toHaveBeenCalledOnce();
    expect(saveStatus(creation.getState())).toBe("Saved");
  });

  test("a save that didn't arrive is sent again, but only after reading the saved state", async () => {
    const creation = open(review());
    const order: string[] = [];
    vi.mocked(creationStateAction)
      .mockImplementationOnce(() => (order.push("read failed"), failed()))
      .mockImplementationOnce(async () => (order.push("read"), server));
    vi.mocked(savePromptAction).mockImplementationOnce(
      () => (order.push("save failed"), failed()),
    );
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    expect(saveStatus(creation.getState())).toBe(NOT_YET);
    expect(hasUnsaved(creation.getState())).toBe(true);
    expect(savePromptAction).toHaveBeenCalledOnce();

    await pass(RETRY_MS);
    expect(order).toEqual(["save failed", "read failed", "read"]);
    expect(savePromptAction).toHaveBeenCalledTimes(2);
    expect(server).toMatchObject({ prompt: "Mine" });
    expect(saveStatus(creation.getState())).toBe("Saved");
  });

  test("text typed after an unknown save is saved on top of it, not treated as another tab's", async () => {
    const creation = open(review());
    vi.mocked(creationStateAction).mockImplementationOnce(failed);
    vi.mocked(savePromptAction).mockImplementationOnce((input) => {
      saves(input, review({ prompt: "Mine", edited: true }));
      return failed();
    });
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    creation.edit("prompt", "Mine, longer");
    await pass(PAUSE_MS);
    expect(creation.getState().aside).toEqual([]);
    expect(server).toMatchObject({ prompt: "Mine, longer" });
  });

  test("a Next that did arrive moves on; one that didn't waits for another click", async () => {
    const creation = open(questions({ answers: { hours: text("9") } }));
    vi.mocked(saveProgressAction).mockImplementationOnce(failed);
    await creation.next();
    expect(creation.getState()).toMatchObject({
      error: OFFLINE,
      server: { position: 1 },
    });
    await pass(RETRY_MS * 3);
    expect(saveProgressAction).toHaveBeenCalledOnce();

    vi.mocked(creationStateAction).mockImplementationOnce(failed);
    vi.mocked(saveProgressAction).mockImplementationOnce((input) => {
      saves(input, questions({ position: 2 }));
      return failed();
    });
    await creation.next();
    expect(creation.getState().error).toBe(OFFLINE);
    await creation.next(); // reads first, finds it's already moved, and says so instead of moving again
    expect(saveProgressAction).toHaveBeenCalledTimes(2);
    expect(creation.getState()).toMatchObject({
      error: null, // it's where the click was going
      server: { position: 2 },
    });
  });

  test("a Create that did arrive opens the agent without creating it again", async () => {
    const creation = open(review());
    vi.mocked(createAgentAction).mockImplementationOnce(() => {
      server = { stage: "created", agentId: "agent-1" };
      return failed();
    });
    await creation.create();
    expect(createAgentAction).toHaveBeenCalledOnce();
    expect(creation.getState().server).toEqual(server);
  });

  test("a Restore that did arrive drops the edit instead of saving it again", async () => {
    const creation = open(review({ prompt: "Old edit", edited: true }));
    creation.edit("prompt", "New edit");
    vi.mocked(savePromptAction).mockImplementationOnce((input) => {
      saves(input, review());
      return failed();
    });
    expect(await creation.restore()).toBeNull();
    await pass(PAUSE_MS + RETRY_MS * 2);
    expect(savePromptAction).toHaveBeenCalledOnce();
    expect(promptIn(creation.getState())).toBe(AI);
    expect(creation.getState().aside).toEqual([]);
  });
});

describe("another tab", () => {
  test("a different prompt saved there: both are kept until the owner chooses", async () => {
    const creation = open(review());
    creation.edit("prompt", "Mine");
    server = review({ revision: 6, prompt: "Theirs", edited: true });
    await pass(PAUSE_MS + RETRY_MS * 2);
    expect(savePromptAction).toHaveBeenCalledOnce();
    expect(server).toMatchObject({ prompt: "Theirs" });
    expect(promptIn(creation.getState())).toBe("Theirs");
    const { aside, error } = creation.getState();
    expect(error).toBe(NEWER);
    expect(aside).toHaveLength(1);
    expect(aside[0]!.label).toBe("Your prompt");
    expect(textOf(aside[0]!)).toBe("Mine");
    expect(hasUnsaved(creation.getState())).toBe(true);

    await creation.create();
    expect(creation.getState().error).toBe(DECIDE_FIRST);
    expect(createAgentAction).not.toHaveBeenCalled();

    creation.use(aside[0]!);
    await pass(0);
    expect(savePromptAction).toHaveBeenLastCalledWith({
      sessionId: ID,
      revision: 6,
      prompt: "Mine",
    });
    expect(hasUnsaved(creation.getState())).toBe(false);
  });

  test("the saved version can be kept instead, and nothing is sent", async () => {
    const creation = open(review());
    creation.edit("prompt", "Mine");
    server = review({ revision: 6, prompt: "Theirs", edited: true });
    await pass(PAUSE_MS);
    creation.discard(creation.getState().aside[0]!);
    await pass(RETRY_MS * 2);
    expect(savePromptAction).toHaveBeenCalledOnce();
    expect(promptIn(creation.getState())).toBe("Theirs");
    expect(hasUnsaved(creation.getState())).toBe(false);
  });

  test("a change to something else doesn't stop this text from being saved", async () => {
    const creation = open(questions());
    creation.edit("answer:hours", text("9 to 6"));
    server = questions({ revision: 3, answers: { pay: SKIPPED } });
    await pass(PAUSE_MS);
    expect(creation.getState().aside).toEqual([]);
    expect(creation.getState().error).toBe(NEWER);
    await pass(RETRY_MS);
    expect(server).toMatchObject({
      answers: { hours: text("9 to 6"), pay: SKIPPED },
    });
  });

  test("a click waiting behind a save stops when that save finds something newer", async () => {
    for (const click of ["create", "restore"] as const) {
      const creation = open(review());
      const slow = held<CreationReply>();
      vi.mocked(savePromptAction).mockClear();
      vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
      creation.edit("prompt", "Mine");
      await pass(PAUSE_MS);
      const clicked = creation[click]();
      server = review({ revision: 9, prompt: "Theirs", edited: true });
      slow.resolve({ state: server, error: "Out of date.", outdated: true });
      await clicked;
      expect(savePromptAction).toHaveBeenCalledOnce();
      expect(createAgentAction).not.toHaveBeenCalled();
      expect(creation.getState().error).toBe(
        click === "create" ? CHECK_AGAIN : NEWER,
      );
      expect(textOf(creation.getState().aside[0]!)).toBe("Mine");
    }
  });

  test("an answer typed here isn't saved to a different question that has the same id", async () => {
    const creation = open(questions());
    creation.edit("answer:hours", text("9 to 6"));
    server = questions({
      revision: 6,
      questions: [{ ...question("hours"), question: "Who delivers?" }],
    });
    await pass(PAUSE_MS + RETRY_MS * 2);
    expect(saveProgressAction).toHaveBeenCalledOnce();
    const [aside] = creation.getState().aside;
    expect(aside!.label).toBe("About hours?");
    expect(textOf(aside!)).toBe("9 to 6");
    expect(canUse(creation.getState(), aside!)).toBe(false);
  });

  test("text typed here is kept when another tab creates the agent", async () => {
    const creation = open(review());
    creation.edit("prompt", "Mine");
    server = { stage: "created", agentId: "agent-1" };
    await creation.check();
    expect(textOf(creation.getState().aside[0]!)).toBe("Mine");
    expect(hasUnsaved(creation.getState())).toBe(true);
  });

  test("an older state that arrives late is ignored", async () => {
    const creation = open(review({ revision: 8, prompt: "Newer" }));
    server = review({ revision: 7, prompt: "Older" });
    await creation.check();
    expect(promptIn(creation.getState())).toBe("Newer");
  });
});

describe("generating", () => {
  const replaceState = vi.fn();
  beforeEach(() => {
    replaceState.mockReset();
    vi.stubGlobal("window", {
      location: { href: "http://localhost/agents/new?template=x&session=bad" },
      history: { replaceState },
    });
  });
  const typed = {
    type: "sales" as const,
    description: "We sell cakes in Hyderabad. ",
    language: "te-IN" as const,
  };

  test("the new session's id is in the URL before the first request, which is sent once", async () => {
    server = { stage: "not_found" };
    const creation = createCreation(null, null);
    expect(inputsIn(creation.getState()).description).toBe("");
    creation.edit("inputs", typed);
    vi.mocked(generateAgentAction).mockImplementationOnce(async (input) => {
      expect(replaceState).toHaveBeenCalledOnce();
      return saves(
        input,
        generating(0, { ...typed, description: typed.description.trim() }),
      );
    });
    await Promise.all([creation.generate(), creation.generate()]);

    const { sessionId } = creation.getState();
    expect(replaceState).toHaveBeenCalledExactlyOnceWith(
      null,
      "",
      `http://localhost/agents/new?template=x&session=${sessionId}`,
    );
    // The description goes exactly as it was typed, and the language on its own.
    expect(generateAgentAction).toHaveBeenCalledExactlyOnceWith({
      sessionId,
      revision: 0,
      ...typed,
    });
    expect(creation.getState().server).toMatchObject({ stage: "generating" });
    expect(hasUnsaved(creation.getState())).toBe(false);
  });

  test("Not sure yet sends null, and a saved session's id stays in the URL", async () => {
    const creation = open({ stage: "not_found" });
    creation.edit("inputs", { ...typed, language: null });
    await creation.generate();
    expect(generateAgentAction).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: ID, revision: 0, language: null }),
    );
    expect(replaceState).not.toHaveBeenCalled();
  });

  test("a refused request keeps the form, and Try again sends the latest revision", async () => {
    const creation = open(prompt({ revision: 7, error: "It timed out." }));
    creation.edit("inputs", typed);
    vi.mocked(generateAgentAction).mockResolvedValueOnce({
      state: server,
      error: "Too many requests.",
    });
    await creation.generate();
    expect(creation.getState().error).toBe("Too many requests.");
    expect(inputsIn(creation.getState())).toEqual(typed);
    await creation.generate();
    expect(generateAgentAction).toHaveBeenLastCalledWith({
      sessionId: ID,
      revision: 7,
      ...typed,
    });
  });

  test("a failed request is never sent again by itself, even once the server is back", async () => {
    const creation = open(prompt());
    creation.edit("inputs", typed);
    vi.mocked(generateAgentAction).mockImplementationOnce(failed);
    await creation.generate();
    expect(creation.getState().error).toBe(OFFLINE);
    await creation.check();
    await pass(RETRY_MS * 10);
    expect(generateAgentAction).toHaveBeenCalledOnce();
    expect(inputsIn(creation.getState())).toEqual(typed);
  });

  test("if the request did arrive, its run is shown instead of starting another", async () => {
    const creation = open(prompt());
    creation.edit("inputs", typed);
    vi.mocked(creationStateAction).mockImplementationOnce(failed);
    vi.mocked(generateAgentAction).mockImplementationOnce((input) => {
      saves(
        input,
        generating(0, { ...typed, description: typed.description.trim() }),
      );
      return failed();
    });
    await creation.generate();
    expect(creation.getState().error).toBe(OFFLINE);
    await creation.generate();
    expect(generateAgentAction).toHaveBeenCalledOnce();
    expect(creation.getState()).toMatchObject({
      server: { stage: "generating" },
      aside: [],
    });
  });

  test("checks one at a time, through network errors, until there's a result", async () => {
    const creation = open(generating());
    const slow = held<CreationState>();
    vi.mocked(creationStateAction).mockReturnValueOnce(slow.promise);
    creation.watch();
    await pass(CHECK_MS * 5);
    expect(creationStateAction).toHaveBeenCalledOnce();

    slow.reject(new TypeError("Failed to fetch"));
    await pass(0);
    expect(creation.getState().error).toBe(CANT_CHECK);
    await pass(CHECK_MS);
    expect(creation.getState().error).toBeNull();

    server = questions();
    await pass(CHECK_MS);
    expect(creation.getState().server).toEqual(server);
    const calls = vi.mocked(creationStateAction).mock.calls.length;
    await pass(CHECK_MS * 5);
    expect(creationStateAction).toHaveBeenCalledTimes(calls);
    expect(generateAgentAction).not.toHaveBeenCalled();
  });

  test("checking stops when the page is left", async () => {
    const stop = open(generating()).watch();
    await pass(CHECK_MS);
    stop();
    await pass(CHECK_MS * 5);
    expect(creationStateAction).toHaveBeenCalledOnce();
  });

  test("a stale run shows as failed, with its inputs, and nothing restarts it", async () => {
    const creation = open(generating());
    creation.watch();
    server = prompt({ revision: 2, error: "The builder stopped." });
    await pass(CHECK_MS * 5);
    expect(creation.getState().server).toEqual(server);
    expect(inputsIn(creation.getState()).description).toBe("We sell cakes.");
    expect(generateAgentAction).not.toHaveBeenCalled();
  });

  test("returning to the description shows what was saved, not an earlier draft of it", async () => {
    const creation = open(questions());
    await creation.back();
    expect(inputsIn(creation.getState())).toEqual({
      type: null,
      description: "We sell cakes.",
      language: null,
    });
  });
});

describe("a description that a run may not have used", () => {
  const yours: CreationInputs = {
    type: "sales",
    description: "We sell flowers in Pune. ",
    language: "hi-IN",
  };
  const asSaved = { ...yours, description: yours.description.trim() };
  /** This tab at revision 3, with its own description typed. */
  function typing() {
    const creation = open(prompt({ revision: 3 }));
    creation.edit("inputs", yours);
    return creation;
  }
  const onlyAside = (creation: ReturnType<typeof open>) => {
    const { aside } = creation.getState();
    expect(aside).toHaveLength(1);
    expect(textOf(aside[0]!)).toBe(yours.description);
    expect(aside[0]!.value).toEqual(yours); // its type and language too
    return aside[0]!;
  };

  test("case A: joining the run another tab started one revision on keeps this description", async () => {
    const creation = typing();
    server = generating(4); // the other tab's: exactly what this tab's own run would be
    await creation.generate();
    expect(generateAgentAction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ revision: 3, ...yours }),
    );
    expect(onlyAside(creation).why).toBe(NOT_USED);
    expect(hasUnsaved(creation.getState())).toBe(true);

    server = questions({ revision: 5 });
    await creation.check();
    expect(canUse(creation.getState(), onlyAside(creation))).toBe(false);
    server = prompt({ revision: 6 });
    await creation.check();
    creation.use(onlyAside(creation));
    expect(inputsIn(creation.getState())).toEqual(yours);
    expect(generateAgentAction).toHaveBeenCalledOnce();
  });

  test("case A: an edited retry that joins this tab's own delayed first request keeps the edit", async () => {
    const creation = open(prompt({ revision: 3 }));
    creation.edit("inputs", { ...yours, description: "The first version." });
    vi.mocked(generateAgentAction).mockImplementationOnce(failed);
    await creation.generate();
    expect(creation.getState().error).toBe(OFFLINE);
    creation.edit("inputs", yours);
    server = generating(4, { ...yours, description: "The first version." }); // it arrives late
    await creation.generate();
    expect(onlyAside(creation).why).toBe(NOT_USED);
  });

  test("case B: refused as out of date, after the other tab's run has finished", async () => {
    const creation = typing();
    server = questions({ revision: 5 });
    vi.mocked(generateAgentAction).mockImplementationOnce(async (input) =>
      saves(input, generating()),
    );
    await creation.generate();
    expect(creation.getState().server).toEqual(server);
    expect(creation.getState().error).toBe(NEWER);
    expect(onlyAside(creation).why).toBe(NOT_USED);
  });

  test("a template nobody edited is kept too, as it was still chosen", async () => {
    server = { stage: "not_found" };
    const creation = createCreation(ID, server, yours);
    server = generating(1);
    await creation.generate();
    expect(onlyAside(creation).why).toBe(NOT_USED);
  });

  test("a lost reply shows no conflict if the run used this description, however late that's read", async () => {
    for (const readFails of [false, true]) {
      const creation = typing();
      vi.mocked(generateAgentAction).mockClear();
      if (readFails)
        vi.mocked(creationStateAction).mockImplementationOnce(failed);
      vi.mocked(generateAgentAction).mockImplementationOnce(() => {
        server = generating(4, asSaved);
        return failed();
      });
      await creation.generate();
      expect(creation.getState().error).toBe(readFails ? OFFLINE : null);
      if (readFails) await creation.generate();
      expect(generateAgentAction).toHaveBeenCalledOnce();
      expect(creation.getState()).toMatchObject({
        server,
        aside: [],
        error: null,
      });
      server = questions({ revision: 5 });
      await creation.check();
      expect(creation.getState().aside).toEqual([]);
      expect(hasUnsaved(creation.getState())).toBe(false);
    }
  });

  test("a lost reply keeps the description if the run that's going used another", async () => {
    const creation = typing();
    vi.mocked(generateAgentAction).mockImplementationOnce(() => {
      server = generating(4);
      return failed();
    });
    await creation.generate();
    expect(onlyAside(creation).why).toBe(NOT_USED);
  });

  test("a lost reply to a run that failed shows why it failed, with no conflict", async () => {
    const creation = typing();
    vi.mocked(creationStateAction).mockImplementationOnce(failed);
    vi.mocked(generateAgentAction).mockImplementationOnce(() => {
      server = prompt({ revision: 5, inputs: asSaved, error: "Busy." });
      return failed();
    });
    await creation.generate();
    await creation.generate();
    expect(generateAgentAction).toHaveBeenCalledOnce();
    expect(creation.getState()).toMatchObject({
      server,
      error: null,
      aside: [],
    });
  });

  test("if its run finished before that could be read, the text is kept until it's known", async () => {
    const creation = typing();
    vi.mocked(creationStateAction).mockImplementationOnce(failed);
    vi.mocked(generateAgentAction).mockImplementationOnce(() => {
      server = questions({ revision: 5 });
      return failed();
    });
    await creation.generate();
    await creation.generate();
    expect(generateAgentAction).toHaveBeenCalledOnce();
    expect(onlyAside(creation).why).toBe(MAYBE_USED);

    server = prompt({ revision: 6, inputs: asSaved }); // as going back shows
    await creation.check();
    expect(creation.getState().aside).toEqual([]);
  });
});

describe("a request that never finishes", () => {
  const ALL = [
    creationStateAction,
    generateAgentAction,
    saveProgressAction,
    savePromptAction,
    createAgentAction,
  ];
  const requests = () =>
    ALL.reduce((n, action) => n + vi.mocked(action).mock.calls.length, 0);
  const HOUR = 3_600_000;

  test("an autosave: nothing joins the queue behind it, and the text can still be edited", async () => {
    const creation = open(review());
    vi.mocked(savePromptAction).mockReturnValueOnce(new Promise(() => {}));
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS + REPLY_MS - 1);
    expect(problemIn(creation.getState())).toBeNull();
    await pass(1);
    expect(problemIn(creation.getState())).toBe(STUCK);
    expect(saveStatus(creation.getState())).toBe("Not saved");

    creation.edit("prompt", "Mine, longer");
    expect(promptIn(creation.getState())).toBe("Mine, longer");
    expect(problemIn(creation.getState())).toBe(STUCK); // typing doesn't hide it
    expect(saveStatus(creation.getState())).toBe("Not saved");
    expect(hasUnsaved(creation.getState())).toBe(true);
    for (const click of ["create", "restore", "back"] as const) {
      await creation[click]();
      expect(problemIn(creation.getState())).toBe(STUCK);
      expect(creation.getState().acting).toBeNull();
    }
    creation.watch();
    await creation.check();
    await pass(HOUR);
    expect(requests()).toBe(1);
  });

  test("when it ends late, what's saved is read first, then newer text is saved over it", async () => {
    for (const arrived of [true, false]) {
      const creation = open(review());
      for (const action of ALL) vi.mocked(action).mockClear();
      const order: string[] = [];
      vi.mocked(creationStateAction).mockImplementationOnce(async () => {
        order.push("read");
        return server;
      });
      const slow = held<CreationReply>();
      vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
      creation.edit("prompt", "Mine");
      await pass(PAUSE_MS + REPLY_MS);
      creation.edit("prompt", "Mine, longer");
      if (arrived) {
        server = review({ revision: 6, prompt: "Mine", edited: true });
        slow.resolve({ state: server });
      } else slow.reject(new TypeError("Failed to fetch"));
      await pass(0);
      expect(order).toEqual(["read"]);
      expect(promptIn(creation.getState())).toBe("Mine, longer");
      await pass(PAUSE_MS);
      expect(savePromptAction).toHaveBeenCalledTimes(2);
      expect(savePromptAction).toHaveBeenLastCalledWith({
        sessionId: ID,
        revision: arrived ? 6 : 5,
        prompt: "Mine, longer",
      });
      expect(creation.getState().aside).toEqual([]);
      expect(problemIn(creation.getState())).toBeNull();
      expect(saveStatus(creation.getState())).toBe("Saved");
    }
  });

  test("when it ends late and everything turns out to be saved, the page says so", async () => {
    const creation = open(review());
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS + REPLY_MS);
    server = review({ revision: 6, prompt: "Mine", edited: true });
    slow.resolve({ state: server });
    await pass(0);
    expect(creation.getState().saveError).toBeNull();
    expect(saveStatus(creation.getState())).toBe("Saved");
    expect(savePromptAction).toHaveBeenCalledOnce();
  });

  test("Skip keeps the typed answer to copy when nothing can be sent", async () => {
    const creation = open(questions({ answers: { pay: SKIPPED } }));
    const typed = text("9 to 6, closed on Sunday");
    vi.mocked(saveProgressAction).mockReturnValueOnce(new Promise(() => {}));
    creation.edit("answer:hours", typed);
    await pass(PAUSE_MS + REPLY_MS);
    await creation.skip();
    expect(creation.getState().error).toBe(STUCK);
    expect(answerIn(creation.getState(), "hours")).toEqual(typed);

    const offline = open(questions());
    vi.mocked(saveProgressAction).mockImplementationOnce(failed);
    vi.mocked(creationStateAction).mockImplementation(failed);
    offline.edit("answer:hours", typed);
    await pass(PAUSE_MS);
    await offline.skip();
    expect(offline.getState().error).toBe(OFFLINE);
    expect(answerIn(offline.getState(), "hours")).toEqual(typed);
  });

  test("its late reply never replaces something newer that's saved or typed", async () => {
    const creation = open(review());
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS + REPLY_MS);
    creation.edit("prompt", "Mine, longer");
    server = review({ revision: 9, prompt: "Theirs", edited: true });
    slow.resolve({
      state: review({ revision: 6, prompt: "Mine", edited: true }),
    });
    await pass(RETRY_MS * 3);
    expect(savePromptAction).toHaveBeenCalledOnce();
    expect(promptIn(creation.getState())).toBe("Theirs");
    expect(textOf(creation.getState().aside[0]!)).toBe("Mine, longer");
  });

  test.each([
    ["generate", generateAgentAction, () => prompt(), START_MS],
    ["create", createAgentAction, () => review(), START_MS],
    [
      "restore",
      savePromptAction,
      () => review({ prompt: "Edited", edited: true }),
      REPLY_MS,
    ],
  ] as const)(
    "%s is never repeated by itself, whether it ends late or not",
    async (click, action, state, limit) => {
      for (const late of ["never", "made", "failed"]) {
        const creation = open(state());
        for (const a of ALL) vi.mocked(a).mockClear();
        const slow = held<CreationReply>();
        vi.mocked(action).mockReturnValueOnce(slow.promise);
        const clicked = creation[click]();
        await pass(limit - 1);
        expect(creation.getState().acting).toBe(click);
        await pass(1);
        await clicked;
        expect(creation.getState().acting).toBeNull(); // the page can be used again
        expect(problemIn(creation.getState())).toBe(STUCK);
        await creation[click]();
        if (late === "made") {
          server =
            click === "generate"
              ? generating(4)
              : click === "create"
                ? { stage: "created", agentId: "agent-1" }
                : review({ revision: 6 });
          slow.resolve({});
        } else if (late === "failed") slow.reject(new TypeError("Failed"));
        await pass(HOUR);
        expect(action).toHaveBeenCalledOnce();
        expect(creationStateAction).toHaveBeenCalledTimes(
          late === "never" ? 0 : 1,
        );
        expect(problemIn(creation.getState())).toBe(
          late === "never" ? STUCK : null,
        );
        expect(creation.getState()).toMatchObject({ server, aside: [] });
      }
    },
  );

  test("text typed after Create stopped waiting is kept when the agent turns out to be created", async () => {
    const creation = open(review());
    const slow = held<CreationReply>();
    vi.mocked(createAgentAction).mockReturnValueOnce(slow.promise);
    const clicked = creation.create();
    await pass(START_MS);
    await clicked;
    creation.edit("prompt", "One more thing");
    server = { stage: "created", agentId: "agent-1" };
    slow.resolve({ state: server });
    await pass(0);
    expect(creation.getState().server).toEqual(server);
    expect(textOf(creation.getState().aside[0]!)).toBe("One more thing");
  });

  test("a click waiting behind it stops with the message instead of being sent", async () => {
    const creation = open(review());
    vi.mocked(savePromptAction).mockReturnValueOnce(new Promise(() => {}));
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    const clicked = creation.create();
    await pass(REPLY_MS);
    await clicked;
    expect(requests()).toBe(1);
    expect(creation.getState()).toMatchObject({ error: STUCK, acting: null });
  });

  test("a check for the result: the checks wait for it to end, then go on", async () => {
    const creation = open(generating());
    const slow = held<CreationState>();
    vi.mocked(creationStateAction).mockReturnValueOnce(slow.promise);
    creation.watch();
    await pass(CHECK_MS + REPLY_MS);
    expect(problemIn(creation.getState())).toBe(STUCK);
    await pass(HOUR);
    expect(requests()).toBe(1);

    slow.resolve(generating());
    await pass(0);
    expect(problemIn(creation.getState())).toBeNull();
    server = questions();
    await pass(CHECK_MS);
    expect(creation.getState().server).toEqual(server);
    expect(generateAgentAction).not.toHaveBeenCalled();
  });

  test("a reply in time leaves nothing behind that stops the page later", async () => {
    const creation = open(review());
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    await pass(HOUR);
    expect(problemIn(creation.getState())).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("leaving the page and coming back", () => {
  test("nothing more is saved, retried or checked, and nothing is left running", async () => {
    const typing = open(review());
    let leave = typing.open();
    await pass(0);
    vi.mocked(creationStateAction).mockClear();
    typing.edit("prompt", "Mine");
    leave();
    await pass(RETRY_MS * 5);
    expect(savePromptAction).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    const retrying = open(review());
    leave = retrying.open();
    await pass(0);
    vi.mocked(savePromptAction).mockImplementationOnce(failed);
    retrying.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    expect(saveStatus(retrying.getState())).toBe(NOT_YET);
    leave();
    vi.mocked(creationStateAction).mockClear();
    await retrying.check();
    await pass(RETRY_MS * 5);
    expect(savePromptAction).toHaveBeenCalledOnce();
    expect(creationStateAction).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("leaving during a save doesn't start the next one", async () => {
    const creation = open(review());
    const leave = creation.open();
    await pass(0);
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    creation.edit("prompt", "Mine, longer");
    await pass(PAUSE_MS); // the next save is waiting its turn
    leave();
    slow.resolve(
      saves({ revision: 5 }, review({ prompt: "Mine", edited: true })),
    );
    await pass(RETRY_MS * 5);
    expect(savePromptAction).toHaveBeenCalledOnce();
    expect(promptIn(creation.getState())).toBe("Mine, longer");
  });

  test("a request that fails after the page is left isn't followed by a check", async () => {
    for (const giveUp of [false, true]) {
      const creation = open(review());
      const leave = creation.open();
      await pass(0);
      vi.mocked(creationStateAction).mockClear();
      const slow = held<CreationReply>();
      vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
      creation.edit("prompt", "Mine");
      await pass(PAUSE_MS);
      if (giveUp) creation.abandon();
      else leave();
      slow.reject(new TypeError("Failed to fetch"));
      await pass(RETRY_MS * 5);
      expect(creationStateAction).not.toHaveBeenCalled();
      expect(promptIn(creation.getState())).toBe("Mine");
    }
  });

  test("coming back reads what's saved first, then saves an edit that wasn't given up", async () => {
    const creation = open(review());
    creation.open()();
    await pass(0);
    creation.edit("prompt", "Mine"); // typed just before the browser's Back
    const order: string[] = [];
    vi.mocked(creationStateAction).mockImplementation(async () => {
      order.push("read");
      return server;
    });
    vi.mocked(savePromptAction).mockImplementationOnce(async (input) => {
      order.push("save");
      return saves(input, review({ prompt: "Mine", edited: true }));
    });
    await pass(RETRY_MS);
    expect(order).toEqual([]);
    creation.open();
    await pass(PAUSE_MS);
    expect(order).toEqual(["read", "save"]);
    expect(saveStatus(creation.getState())).toBe("Saved");
  });

  test("coming back to something newer keeps both", async () => {
    const creation = open(review());
    const leave = creation.open();
    await pass(0);
    creation.edit("prompt", "Mine");
    leave();
    server = review({ revision: 8, prompt: "Theirs", edited: true });
    creation.open();
    await pass(RETRY_MS);
    expect(savePromptAction).not.toHaveBeenCalled();
    expect(promptIn(creation.getState())).toBe("Theirs");
    expect(textOf(creation.getState().aside[0]!)).toBe("Mine");
  });

  test("an edit given up by leaving without saving is never saved by itself, but it's kept to choose", async () => {
    const creation = open(review());
    const leave = creation.open();
    await pass(0);
    creation.edit("prompt", "Mine");
    creation.abandon();
    await pass(RETRY_MS); // the next page is slow to open
    expect(savePromptAction).not.toHaveBeenCalled();
    expect(saveStatus(creation.getState())).toBe("Not saved");
    leave();
    await pass(RETRY_MS);

    creation.open();
    await pass(RETRY_MS * 5);
    expect(savePromptAction).not.toHaveBeenCalled();
    expect(promptIn(creation.getState())).toBe(AI);
    const [aside] = creation.getState().aside;
    expect(textOf(aside!)).toBe("Mine");
    expect(aside!.why).toBe(LEFT);

    creation.use(aside!);
    await pass(0);
    expect(server).toMatchObject({ prompt: "Mine" });
  });

  test("a given-up edit is kept even if what's saved can't be read yet", async () => {
    const creation = open(review());
    const leave = creation.open();
    await pass(0);
    creation.edit("prompt", "Mine");
    creation.abandon();
    leave();
    vi.mocked(creationStateAction).mockImplementation(failed);
    creation.open();
    await pass(RETRY_MS * 5);
    expect(savePromptAction).not.toHaveBeenCalled();
    expect(textOf(creation.getState().aside[0]!)).toBe("Mine");
  });

  test("a given-up edit that a save under way had already sent isn't shown as unsaved", async () => {
    const creation = open(review());
    const leave = creation.open();
    await pass(0);
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    creation.abandon();
    leave();
    creation.open();
    slow.resolve(
      saves({ revision: 5 }, review({ prompt: "Mine", edited: true })),
    );
    await pass(RETRY_MS);
    expect(creation.getState().aside).toEqual([]);
    expect(saveStatus(creation.getState())).toBe("Saved");
  });

  test("if the page stays open after all, editing again saves again", async () => {
    const creation = open(review());
    creation.open();
    await pass(0);
    creation.edit("prompt", "Mine");
    creation.abandon();
    creation.edit("prompt", "Mine, longer");
    await pass(PAUSE_MS);
    expect(server).toMatchObject({ prompt: "Mine, longer" });
  });

  test("a click waiting behind a save isn't sent once the page is left, and says so on the way back", async () => {
    for (const giveUp of [false, true]) {
      const creation = open(review());
      const leave = creation.open();
      await pass(0);
      const slow = held<CreationReply>();
      vi.mocked(savePromptAction).mockReset();
      vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
      creation.edit("prompt", "Mine");
      await pass(PAUSE_MS);
      const clicked = creation.create();
      if (giveUp) creation.abandon();
      leave();
      slow.resolve(
        saves({ revision: 5 }, review({ prompt: "Mine", edited: true })),
      );
      await clicked;
      creation.open();
      await pass(RETRY_MS);
      expect(createAgentAction).not.toHaveBeenCalled();
      expect(creation.getState()).toMatchObject({
        error: LEFT_FIRST,
        acting: null,
      });
    }
  });

  test("a request that gets stuck, then ends while the page is away, is dealt with on the way back", async () => {
    const creation = open(review());
    const leave = creation.open();
    await pass(0);
    vi.mocked(creationStateAction).mockClear();
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS + REPLY_MS);
    leave();
    slow.reject(new TypeError("Failed to fetch"));
    await pass(RETRY_MS * 5);
    expect(creationStateAction).not.toHaveBeenCalled();
    expect(savePromptAction).toHaveBeenCalledOnce();

    creation.open();
    await pass(PAUSE_MS);
    expect(creationStateAction).toHaveBeenCalledOnce();
    expect(server).toMatchObject({ prompt: "Mine" });
  });
});

describe("errors that need the page refreshed", () => {
  const ERRORS = [
    [
      "a redirect to sign-in",
      SIGNED_OUT,
      () =>
        Object.assign(new Error("NEXT_REDIRECT"), {
          digest: "NEXT_REDIRECT;push;/sign-in;307;",
        }),
    ],
    [
      "an action from an older deploy",
      UPDATED,
      () => new UnrecognizedActionError("Server Action was not found"),
    ],
    [
      "a reply that isn't an action's, as without a sign-in cookie",
      NOT_TAKEN,
      () => new Error("An unexpected response was received from the server."),
    ],
  ] as const;

  test.each(ERRORS)(
    "%s stops every automatic request, keeps the text and says what to do",
    async (_, message, error) => {
      const creation = open(review());
      const leave = creation.open();
      await pass(0);
      vi.mocked(creationStateAction).mockClear();
      vi.mocked(savePromptAction).mockRejectedValueOnce(error());
      creation.edit("prompt", "Mine");
      await pass(PAUSE_MS);
      expect(problemIn(creation.getState())).toBe(message);
      expect(message).toMatch(/Copy any unsaved text, then refresh/);
      creation.edit("prompt", "Mine, longer");
      await pass(RETRY_MS * 5);
      // Coming back, as with the browser's Back from sign-in, mustn't send them away again.
      leave();
      creation.open();
      await creation.check();
      await pass(RETRY_MS * 5);
      expect(savePromptAction).toHaveBeenCalledOnce();
      expect(creationStateAction).not.toHaveBeenCalled();
      expect(promptIn(creation.getState())).toBe("Mine, longer");
      expect(saveStatus(creation.getState())).toBe("Not saved");
      expect(problemIn(creation.getState())).toBe(message);
    },
  );

  test.each(ERRORS)(
    "%s also stops the checks for a result, and the page is ready for a click again",
    async (_, message, error) => {
      const waiting = open(generating());
      vi.mocked(creationStateAction).mockRejectedValueOnce(error());
      waiting.watch();
      await pass(CHECK_MS * 10);
      expect(creationStateAction).toHaveBeenCalledOnce();
      expect(problemIn(waiting.getState())).toBe(message);

      const creation = open(prompt());
      vi.mocked(generateAgentAction).mockRejectedValueOnce(error());
      await creation.generate();
      await pass(RETRY_MS * 5);
      expect(generateAgentAction).toHaveBeenCalledOnce();
      expect(creationStateAction).toHaveBeenCalledOnce();
      expect(creation.getState().acting).toBeNull();
      expect(problemIn(creation.getState())).toBe(message);
    },
  );

  test("after one stopped a check, a click still reads what's saved before it sends anything", async () => {
    const creation = open(review());
    vi.mocked(creationStateAction).mockRejectedValueOnce(ERRORS[2][2]());
    await creation.check();
    server = review({ revision: 9, prompt: "Theirs", edited: true });
    await creation.restore();
    expect(savePromptAction).not.toHaveBeenCalled();
    expect(creation.getState()).toMatchObject({ server, error: NEWER });
  });

  test("a stuck request that ends with one is treated the same", async () => {
    const creation = open(review());
    const slow = held<CreationReply>();
    vi.mocked(savePromptAction).mockReturnValueOnce(slow.promise);
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS + REPLY_MS);
    slow.reject(new UnrecognizedActionError("Server Action was not found"));
    await pass(RETRY_MS * 5);
    expect(problemIn(creation.getState())).toBe(UPDATED);
    expect(creationStateAction).not.toHaveBeenCalled();
    expect(savePromptAction).toHaveBeenCalledOnce();
  });

  test("after signing in somewhere else, a click reads what's saved first, and saving goes on", async () => {
    const creation = open(review());
    vi.mocked(savePromptAction).mockRejectedValueOnce(ERRORS[2][2]());
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    vi.mocked(creationStateAction).mockRejectedValueOnce(ERRORS[2][2]());
    await creation.create();
    expect(problemIn(creation.getState())).toBe(NOT_TAKEN); // still signed out
    expect(createAgentAction).not.toHaveBeenCalled();

    server = review({ revision: 7, aiPrompt: `${AI} More.` }); // changed meanwhile, but not this text
    await creation.create();
    expect(createAgentAction).not.toHaveBeenCalled();
    expect(creation.getState()).toMatchObject({
      error: CHECK_AGAIN,
      stopped: null,
    });
    await pass(PAUSE_MS);
    expect(server).toMatchObject({ prompt: "Mine" });
  });
});

describe("a click that stops because something else was saved", () => {
  /** A save that arrived, though neither its reply nor the saved state could be read. */
  async function unknownSave() {
    const creation = open(review());
    vi.mocked(creationStateAction).mockImplementationOnce(failed);
    vi.mocked(savePromptAction).mockImplementationOnce((input) => {
      saves(input, review({ prompt: "Mine", edited: true }));
      return failed();
    });
    creation.edit("prompt", "Mine");
    await pass(PAUSE_MS);
    return creation;
  }

  test("Create asks for another click, and the second one creates one agent", async () => {
    const creation = await unknownSave();
    await creation.create();
    expect(createAgentAction).not.toHaveBeenCalled();
    expect(creation.getState().error).toBe(CHECK_AGAIN);
    expect(promptIn(creation.getState())).toBe("Mine");

    await Promise.all([creation.create(), creation.create()]);
    expect(createAgentAction).toHaveBeenCalledOnce();
    expect(creation.getState().server).toEqual({
      stage: "created",
      agentId: "agent-1",
    });
  });

  test("once it's known to be saved, the save isn't still shown as failed", async () => {
    const creation = await unknownSave();
    expect(saveStatus(creation.getState())).toBe(NOT_YET);
    await creation.create();
    expect(saveStatus(creation.getState())).toBe("Saved");
    expect(creation.getState().saveError).toBeNull();
  });

  test("Create that's itself refused as out of date asks for another click too", async () => {
    const creation = open(review());
    server = review({ revision: 8 });
    await creation.create();
    expect(creation.getState()).toMatchObject({ server, error: CHECK_AGAIN });
    await creation.create();
    expect(createAgentAction).toHaveBeenCalledTimes(2);
    expect(creation.getState().server).toMatchObject({ stage: "created" });
  });

  test("Restore and Back say something changed, and so do Next and Skip", async () => {
    for (const click of ["restore", "back"] as const) {
      const creation = await unknownSave();
      await creation[click]();
      expect(creation.getState().error).toBe(NEWER);
      expect(creation.getState().server).toEqual(server);
    }
    for (const click of ["next", "skip"] as const) {
      const creation = open(questions());
      vi.mocked(creationStateAction).mockImplementationOnce(failed);
      vi.mocked(saveProgressAction).mockImplementationOnce((input) => {
        saves(input, questions({ answers: { hours: text("9") } }));
        return failed();
      });
      creation.edit("answer:hours", text("9"));
      await pass(PAUSE_MS);
      await creation[click]();
      expect(creation.getState().error).toBe(NEWER);
    }
  });

  test("it says nothing only if what the click asked for has happened", async () => {
    const creation = open(review());
    vi.mocked(creationStateAction).mockImplementationOnce(failed);
    vi.mocked(createAgentAction).mockImplementationOnce(() => {
      server = { stage: "created", agentId: "agent-1" };
      return failed();
    });
    await creation.create();
    await creation.create();
    expect(createAgentAction).toHaveBeenCalledOnce();
    expect(creation.getState()).toMatchObject({ server, error: null });
  });
});
