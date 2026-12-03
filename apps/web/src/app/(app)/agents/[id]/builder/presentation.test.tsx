import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { EMPTY_REQUIREMENTS } from "@/server/builder/schemas";
import type { ChatMessage } from "@/server/builder/model";

import { Conversation } from "./conversation";
import { GenerateButton } from "./generate-button";
import { LIST_FIELDS } from "./requirement-fields";
import { RequirementsForm } from "./requirements-form";

const mocks = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  setters: [] as ((next: unknown) => void)[],
  useActionState: vi.fn(),
  useOptimistic: vi.fn(),
  useEffect: vi.fn(),
  useRef: vi.fn(),
  useTransition: vi.fn(),
  sendMessageAction: vi.fn(),
  retryAction: vi.fn(),
  saveRequirementsAction: vi.fn(),
  generateAction: vi.fn(),
}));

vi.mock("@/app/(app)/agents/[id]/builder/actions", () => ({
  sendMessageAction: mocks.sendMessageAction,
  retryAction: mocks.retryAction,
  saveRequirementsAction: mocks.saveRequirementsAction,
  generateAction: mocks.generateAction,
}));

// Static markup is the project's existing no-DOM test strategy. These hooks
// keep state and action states controllable without a browser test dependency.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useActionState: (...args: unknown[]) => mocks.useActionState(...args),
    useOptimistic: (...args: unknown[]) => mocks.useOptimistic(...args),
    useEffect: (...args: unknown[]) => mocks.useEffect(...args),
    useRef: (initial: unknown) => mocks.useRef(initial),
    useState: (initial: unknown) => {
      const index = mocks.cursor++;
      if (!(index in mocks.values)) mocks.values[index] = initial;
      mocks.setters[index] ??= (next: unknown) => {
        mocks.values[index] =
          typeof next === "function"
            ? (next as (current: unknown) => unknown)(mocks.values[index])
            : next;
      };
      return [mocks.values[index], mocks.setters[index]] as const;
    },
    useTransition: (...args: unknown[]) => mocks.useTransition(...args),
  };
});

const source = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(name, import.meta.url)),
    "utf8",
  ).replaceAll("&#x27;", "'");

const renderConversation = (
  messages: ChatMessage[],
  sendState: { error?: string } = {},
  sendPending = false,
  retryState: { error?: string } = {},
  retryPending = false,
) => {
  mocks.useActionState
    .mockReset()
    .mockReturnValueOnce([sendState, vi.fn(), sendPending])
    .mockReturnValueOnce([retryState, vi.fn(), retryPending]);
  mocks.useOptimistic.mockReturnValue([messages, vi.fn()]);
  return renderToStaticMarkup(
    <Conversation agentId="agent-1" messages={messages} />,
  )
    .replaceAll("<!-- -->", "")
    .replaceAll("&#x27;", "'");
};

const status = (html: string) =>
  /<p role="status"[^>]*>(.*?)<\/p>/.exec(html)?.[1] ?? "";
const button = (html: string) =>
  /<button[^>]*>.*?<\/button>/.exec(html)?.[0] ?? "";
const isDisabled = (html: string) =>
  /<button[^>]*\sdisabled(=|\s|>)/.test(html);

beforeEach(() => {
  mocks.cursor = 0;
  mocks.values = [];
  mocks.setters = [];
  mocks.useActionState.mockReset();
  mocks.useOptimistic.mockReset();
  mocks.useEffect.mockReset();
  mocks.useRef.mockReset();
  mocks.useTransition.mockReset();
  mocks.sendMessageAction.mockReset();
  mocks.retryAction.mockReset();
  mocks.saveRequirementsAction.mockReset();
  mocks.generateAction.mockReset();

  mocks.useRef.mockImplementation((initial: unknown) => ({
    current: initial,
  }));
  mocks.useOptimistic.mockImplementation(
    (base: ChatMessage[]) => [base, vi.fn()] as const,
  );
  mocks.useTransition.mockReturnValue([false, vi.fn()]);
  mocks.sendMessageAction.mockResolvedValue({});
  mocks.retryAction.mockResolvedValue({});
  mocks.saveRequirementsAction.mockResolvedValue({ saved: true });
  mocks.generateAction.mockResolvedValue({});
});

describe("builder chat presentation", () => {
  test("pending chat copy announces thinking and disables send", () => {
    const html = renderConversation(
      [{ role: "assistant", text: "What should the agent do?" }],
      {},
      true,
    );

    expect(html).toContain("Thinking…");
    expect(html).toContain("placeholder=");
    expect(html).toContain("disabled");
    expect(html).not.toContain("Ask the builder again");
  });

  test("pending suppresses stale send and retry errors", () => {
    const sendPending = renderConversation(
      [{ role: "assistant", text: "What should the agent do?" }],
      { error: "The previous send failed." },
      true,
      { error: "The previous retry failed." },
      false,
    );
    expect(sendPending).not.toContain("The previous send failed.");
    expect(sendPending).not.toContain("The previous retry failed.");

    const retryPending = renderConversation(
      [{ role: "user", text: "Please book appointments." }],
      { error: "The previous send failed." },
      false,
      { error: "The previous retry failed." },
      true,
    );
    expect(retryPending).not.toContain("The previous send failed.");
    expect(retryPending).not.toContain("The previous retry failed.");
  });

  test("send errors render in the alert region", () => {
    const html = renderConversation(
      [{ role: "assistant", text: "What should the agent do?" }],
      { error: "The builder couldn't answer. Try again." },
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain("The builder couldn't answer. Try again.");
  });

  test("retry errors preserve the retry action", () => {
    const html = renderConversation(
      [{ role: "user", text: "Please book appointments." }],
      {},
      false,
      { error: "The retry didn't complete." },
      false,
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain("The retry didn't complete.");
    expect(html).toContain("Ask the builder again");
  });

  test("an unanswered final user message offers to ask the builder again", () => {
    const html = renderConversation([
      { role: "user", text: "Please book appointments." },
    ]);

    expect(html).toContain("Ask the builder again");
  });

  test("send adds the user's text optimistically and then calls the action", async () => {
    const addShown = vi.fn();
    const messages: ChatMessage[] = [
      { role: "assistant", text: "What can I help with?" },
    ];
    mocks.useOptimistic.mockImplementation(
      (base: ChatMessage[]) => [base, addShown] as const,
    );
    mocks.useActionState
      .mockReset()
      .mockReturnValueOnce([{}, vi.fn(), false])
      .mockReturnValueOnce([{}, vi.fn(), false]);

    Conversation({ agentId: "agent-1", messages });

    const [sendReducer] = mocks.useActionState.mock.calls[0] as [
      (previous: unknown, form: FormData) => Promise<unknown>,
    ];
    const form = new FormData();
    form.set("message", "  Book the 10am call  ");
    await sendReducer({}, form);

    expect(addShown).toHaveBeenCalledWith("Book the 10am call");
    expect(mocks.sendMessageAction).toHaveBeenCalledWith("agent-1", {}, form);

    const [, optimisticReducer] = mocks.useOptimistic.mock.calls[0] as [
      ChatMessage[],
      (base: ChatMessage[], text: string) => ChatMessage[],
    ];
    expect(optimisticReducer(messages, "Book the 10am call")).toEqual([
      ...messages,
      { role: "user", text: "Book the 10am call" },
    ]);
  });

  test("retry wiring calls the retry action for this agent", async () => {
    mocks.useOptimistic.mockImplementation(
      (base: ChatMessage[]) => [base, vi.fn()] as const,
    );
    mocks.useActionState
      .mockReset()
      .mockReturnValueOnce([{}, vi.fn(), false])
      .mockReturnValueOnce([{}, vi.fn(), false]);

    Conversation({
      agentId: "agent-1",
      messages: [{ role: "user", text: "Please retry." }],
    });

    const [retryReducer] = mocks.useActionState.mock.calls[1] as [
      () => Promise<unknown>,
    ];
    await retryReducer();

    expect(mocks.retryAction).toHaveBeenCalledWith("agent-1");
  });

  test("long chat text and narrow geometry reserve space and wrap", () => {
    const messages: ChatMessage[] = [
      { role: "user", text: "u".repeat(300) },
      { role: "assistant", text: "a".repeat(300) },
    ];
    const html = renderConversation(messages);

    expect(html).toContain("min-w-0");
    expect(html).toContain("wrap-break-word");
    expect(html).toContain("max-w-[85%]");
  });

  test("chat source keeps pending, retry, optimistic, and 320-safe structure", () => {
    const conversation = source("./conversation.tsx");

    expect(conversation).toContain("Thinking…");
    expect(conversation).toContain("Ask the builder again");
    expect(conversation).toContain("useOptimistic");
    expect(conversation).toContain("addShown");
    expect(conversation).toContain('role="alert"');
    expect(conversation).toContain("min-w-0");
    expect(conversation).toContain("wrap-break-word");
  });

  test("chat source guards Enter submission during IME composition", () => {
    const conversation = source("./conversation.tsx");

    expect(conversation).toContain("event.nativeEvent.isComposing");
  });
});

describe("manual requirements save presentation", () => {
  test("saving disables the submit and shows pending copy", () => {
    mocks.useTransition.mockReturnValue([true, vi.fn()]);
    mocks.cursor = 0;
    mocks.values = [];

    const html = renderToStaticMarkup(
      <RequirementsForm agentId="agent-1" requirements={EMPTY_REQUIREMENTS} />,
    );

    expect(html).toContain("Saving…");
    expect(button(html)).toContain("disabled");
  });

  test("a successful save presents Saved without an alert", () => {
    mocks.useTransition.mockReturnValue([false, vi.fn()]);
    mocks.values = [{ saved: true }];
    mocks.cursor = 0;

    const html = renderToStaticMarkup(
      <RequirementsForm agentId="agent-1" requirements={EMPTY_REQUIREMENTS} />,
    );

    expect(status(html)).toBe("Saved.");
    expect(html).not.toContain('role="alert"');
  });

  test("a save error stays in the status region with destructive copy", () => {
    mocks.useTransition.mockReturnValue([false, vi.fn()]);
    mocks.values = [{ error: "Write every opening-hours line clearly." }];
    mocks.cursor = 0;

    const html = renderToStaticMarkup(
      <RequirementsForm agentId="agent-1" requirements={EMPTY_REQUIREMENTS} />,
    );

    expect(status(html)).toBe("Write every opening-hours line clearly.");
    expect(html).toMatch(/<p role="status" class="[^"]*text-destructive/);
  });

  test("manual save wiring preserves edits and resolves success or error", () => {
    const form = source("./requirements-form.tsx");

    expect(form).toContain("saveRequirementsAction(agentId, data)");
    expect(form).toContain("setResult(await");
    expect(form).toContain("Saving…");
    expect(form).toContain("result.saved");
    expect(form).toContain("result.error");
  });

  test("manual form uses narrow-safe form and control classes", () => {
    const form = source("./requirements-form.tsx");
    const html = renderToStaticMarkup(
      <RequirementsForm
        agentId="agent-1"
        requirements={{
          ...EMPTY_REQUIREMENTS,
          business_name: "x".repeat(300),
        }}
      />,
    );

    expect(form).toContain("min-w-0");
    expect(form).toContain("w-full");
    expect(html).toContain("min-w-0");
  });
});

describe("generate readiness presentation", () => {
  test("not-ready generate is disabled and explains readiness", () => {
    mocks.useActionState.mockReturnValue([{}, vi.fn(), false]);

    const html = renderToStaticMarkup(
      <GenerateButton
        agentId="agent-1"
        ready={false}
        hasDesign={false}
        hasPrompt={false}
      />,
    );

    expect(isDisabled(html)).toBe(true);
    expect(button(html)).toContain("Generate the agent");
    expect(html).toContain(
      "Available once everything under “Needed before generating”",
    );
  });

  test("ready generate is enabled and creates a first draft", () => {
    mocks.useActionState.mockReturnValue([{}, vi.fn(), false]);

    const html = renderToStaticMarkup(
      <GenerateButton
        agentId="agent-1"
        ready={true}
        hasDesign={false}
        hasPrompt={false}
      />,
    );

    expect(isDisabled(html)).toBe(false);
    expect(button(html)).toContain("Generate the agent");
    expect(html).toContain("Creates a full draft you can review and edit");
  });

  test("a design that already exists offers generate again", () => {
    mocks.useActionState.mockReturnValue([{}, vi.fn(), false]);

    const html = renderToStaticMarkup(
      <GenerateButton
        agentId="agent-1"
        ready={true}
        hasDesign={true}
        hasPrompt={false}
      />,
    );

    expect(button(html)).toContain("Generate again");
    expect(html).toContain("Replaces the current draft with a new design");
    expect(html).not.toContain("Training");
  });

  test("with a prompt, it says before Generate what changes, what doesn't, and how to remove a rule", () => {
    mocks.useActionState.mockReturnValue([{}, vi.fn(), false]);

    const html = renderToStaticMarkup(
      <GenerateButton agentId="agent-1" ready hasDesign hasPrompt />,
    ).replaceAll("&#x27;", "'");

    expect(html).toContain("Redesigns the call script");
    expect(html).toContain(
      `adds new rules from “${LIST_FIELDS.restrictions}” and “${LIST_FIELDS.escalation}”`,
    );
    expect(html).toContain("The prompt won't change; edit it in Training.");
    expect(html).toContain("delete it both here and in Training");
    expect(html).toContain("the next Generate adds it back");
    expect(html).not.toContain("Replaces the current draft");
  });

  test("pending generate announces the minute-long design step", () => {
    mocks.useActionState.mockReturnValue([{}, vi.fn(), true]);

    const html = renderToStaticMarkup(
      <GenerateButton
        agentId="agent-1"
        ready={true}
        hasDesign={false}
        hasPrompt={false}
      />,
    );

    expect(isDisabled(html)).toBe(true);
    expect(button(html)).toContain("Designing your agent…");
    expect(html).toContain("This takes up to a minute");
  });

  test("generate errors render in the alert region", () => {
    mocks.useActionState.mockReturnValue([
      { error: "The draft couldn't be generated." },
      vi.fn(),
      false,
    ]);

    const html = renderToStaticMarkup(
      <GenerateButton
        agentId="agent-1"
        ready={true}
        hasDesign={false}
        hasPrompt={false}
      />,
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain("The draft couldn&#x27;t be generated.");
  });

  test("a generate error is plain text for React to escape, never raw HTML", () => {
    const error = `<img src=x onerror=1> & "x"`;
    mocks.useActionState.mockReturnValue([{ error }, vi.fn(), false]);

    const form = GenerateButton({
      agentId: "agent-1",
      ready: true,
      hasDesign: false,
      hasPrompt: false,
    }) as ReactElement<{ children: ReactElement<Record<string, unknown>>[] }>;
    const alert = form.props.children.find(
      (child) => child?.props?.role === "alert",
    )!;
    expect(alert.props.dangerouslySetInnerHTML).toBeUndefined();
    expect(alert.props.children).toBe(error);

    const html = renderToStaticMarkup(form);
    expect(html).toContain("&lt;img src=x onerror=1&gt; &amp; &quot;x&quot;");
    expect(html).not.toContain("<img");
  });

  test("generate and builder shell use narrow-safe responsive classes", () => {
    const generate = source("./generate-button.tsx");
    const conversation = source("./conversation.tsx");
    const requirements = source("./requirements-form.tsx");

    expect(generate).toContain("min-w-0");
    expect(generate).toContain("w-full");
    expect(generate).toContain("wrap-break-word");
    expect(conversation).toContain("min-w-0");
    expect(conversation).toContain("wrap-break-word");
    expect(requirements).toContain("min-w-0");
    expect(requirements).toContain("w-full");
  });
});
