import type { ReactElement, ReactNode } from "react";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { saveAgentPromptAction } from "@/app/(app)/agents/[id]/training/actions";
import { PromptForm } from "@/app/(app)/agents/[id]/training/prompt-form";
import { PromptEditor } from "@/components/prompt-editor";

// There's no browser here: the form's state is kept between renders, and a click calls the button's handler.
const hooks = vi.hoisted(() => ({
  at: 0,
  values: [] as unknown[],
  saving: false,
  work: Promise.resolve() as Promise<unknown>,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: () => {},
  useState: (initial: unknown) => {
    const i = hooks.at++;
    if (!(i in hooks.values)) hooks.values[i] = initial;
    return [hooks.values[i], (next: unknown) => (hooks.values[i] = next)];
  },
  useTransition: () => [
    hooks.saving,
    (work: () => Promise<void>) => {
      hooks.saving = true;
      hooks.work = work().finally(() => (hooks.saving = false));
    },
  ],
}));
vi.mock("@/app/(app)/agents/[id]/training/actions", () => ({
  saveAgentPromptAction: vi.fn(),
}));

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const words = (node: ReactNode): string =>
  Array.isArray(node)
    ? node.map(words).join("")
    : typeof node === "object" && node && "props" in node
      ? words((node as El).props.children)
      : typeof node === "string"
        ? node
        : "";
/** The elements as they'd be rendered, with our own small component replaced by what it returns. */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand);
  if (typeof node !== "object" || !node || !("props" in node)) return node;
  const el = node as El;
  return typeof el.type === "function" && el.type.name === "NewerVersion"
    ? expand((el.type as (props: unknown) => ReactNode)(el.props))
    : ({
        ...el,
        props: { ...el.props, children: expand(el.props.children) },
      } as El);
}
function find(node: ReactNode, match: (el: El) => boolean): El | undefined {
  if (Array.isArray(node))
    return node.map((n) => find(n as ReactNode, match)).find(Boolean);
  if (typeof node !== "object" || !node || !("props" in node)) return undefined;
  const el = node as El;
  return match(el) ? el : find(el.props.children, match);
}

let prompt: string; // the page's, from the server
function form() {
  const render = () => {
    hooks.at = 0;
    return PromptForm({ agentId: "agent-1", prompt });
  };
  render(); // as React does when a render changes state, it's rendered again
  return expand(render());
}
const editor = () =>
  find(form(), (el) => el.type === PromptEditor)!
    .props as unknown as Parameters<typeof PromptEditor>[0];
const button = (label: string) =>
  find(form(), (el) => Boolean(el.props.onClick) && words(el) === label);
const click = (label: string) => (button(label)!.props.onClick as () => void)();

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(hooks, { at: 0, values: [], saving: false });
  prompt = "Old";
});

describe("the prompt in Training", () => {
  test("what's typed during a save stays, and the next save starts from what was saved", async () => {
    let reply!: (outcome: { problems: number; prompt: string }) => void;
    vi.mocked(saveAgentPromptAction).mockReturnValueOnce(
      new Promise((resolve) => (reply = resolve)),
    );
    expect(button("Save prompt")!.props.disabled).toBe(true);
    editor().onChange("New ");
    expect(editor().status).toBe("Unsaved changes");
    click("Save prompt");
    expect(saveAgentPromptAction).toHaveBeenCalledWith(
      "agent-1",
      "New ",
      "Old",
    );
    expect(button("Saving…")!.props.disabled).toBe(true);

    editor().onChange("New and more");
    prompt = "New"; // the page's own refresh arrives first
    expect(editor().value).toBe("New and more");
    reply({ problems: 0, prompt: "New" });
    await hooks.work;
    expect(editor().value).toBe("New and more");

    vi.mocked(saveAgentPromptAction).mockResolvedValueOnce({
      problems: 2,
      prompt: "New and more",
    });
    click("Save prompt");
    await hooks.work;
    expect(saveAgentPromptAction).toHaveBeenLastCalledWith(
      "agent-1",
      "New and more",
      "New",
    );
    expect(editor().status).toBe("Saved · the call flow still has 2 to fix");
    expect(button("Save prompt")!.props.disabled).toBe(true);
  });

  test("a newer prompt is never replaced without asking, and either can be kept", async () => {
    for (const choice of ["Keep my version", "Use the saved version"]) {
      Object.assign(hooks, { at: 0, values: [] });
      vi.mocked(saveAgentPromptAction).mockReset();
      vi.mocked(saveAgentPromptAction).mockResolvedValueOnce({
        error: "Not saved: the prompt was changed somewhere else.",
        newer: "Theirs",
      });
      editor().onChange("Mine");
      click("Save prompt");
      await hooks.work;
      expect(editor().value).toBe("Mine");
      expect(editor().failed).toBe(true);
      expect(words(form())).toContain("Theirs");
      expect(button("Save prompt")!.props.disabled).toBe(true);

      click(choice);
      const mine = choice === "Keep my version";
      expect(editor().value).toBe(mine ? "Mine" : "Theirs");
      expect(button("Save prompt")!.props.disabled).toBe(!mine);
      expect(saveAgentPromptAction).toHaveBeenCalledOnce();
      if (!mine) continue;
      vi.mocked(saveAgentPromptAction).mockResolvedValueOnce({
        prompt: "Mine",
      });
      click("Save prompt");
      await hooks.work;
      expect(saveAgentPromptAction).toHaveBeenLastCalledWith(
        "agent-1",
        "Mine",
        "Theirs",
      );
    }
  });

  test("a failed request keeps the text and says it may not be saved", async () => {
    vi.mocked(saveAgentPromptAction).mockRejectedValueOnce(
      new TypeError("Failed to fetch"),
    );
    editor().onChange("Mine");
    click("Save prompt");
    await hooks.work;
    expect(editor().value).toBe("Mine");
    expect(editor().failed).toBe(true);
    expect(editor().status).toContain("may not be saved");
    expect(saveAgentPromptAction).toHaveBeenCalledOnce();
    expect(button("Save prompt")!.props.disabled).toBe(false);
  });

  test.each([
    [
      "signed out",
      "sign in again",
      Object.assign(new Error("NEXT_REDIRECT"), {
        digest: "NEXT_REDIRECT;push;/sign-in;307;",
      }),
    ],
    [
      "a new deploy",
      "has been updated",
      new UnrecognizedActionError("Server Action was not found"),
    ],
  ])("%s: it keeps the text and says what to do", async (_, says, error) => {
    vi.mocked(saveAgentPromptAction).mockRejectedValueOnce(error);
    editor().onChange("Mine");
    click("Save prompt");
    await expect(hooks.work).resolves.toBeUndefined();
    expect(editor().value).toBe("Mine");
    expect(editor().failed).toBe(true);
    expect(editor().status).toContain(says);
    expect(editor().status).toContain("Copy any unsaved text");
  });

  test("a change made elsewhere during a save shows after it", async () => {
    let reply!: (outcome: { problems: number; prompt: string }) => void;
    vi.mocked(saveAgentPromptAction).mockReturnValueOnce(
      new Promise((resolve) => (reply = resolve)),
    );
    editor().onChange("Mine");
    click("Save prompt");
    prompt = "Theirs, after mine";
    expect(editor().value).toBe("Mine");
    reply({ problems: 0, prompt: "Mine" });
    await hooks.work;
    expect(editor().value).toBe("Theirs, after mine");
  });

  test("a change made elsewhere shows, unless there are edits here", () => {
    expect(editor().value).toBe("Old");
    prompt = "Theirs";
    expect(editor().value).toBe("Theirs");
    editor().onChange("Mine");
    prompt = "Theirs again";
    expect(editor().value).toBe("Mine");
  });

  test("an empty or too-long prompt can't be saved", () => {
    for (const text of ["  ", "x".repeat(12_001)]) {
      editor().onChange(text);
      expect(button("Save prompt")!.props.disabled).toBe(true);
    }
  });
});
