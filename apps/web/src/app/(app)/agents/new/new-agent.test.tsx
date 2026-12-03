import { randomUUID } from "node:crypto";

import { after } from "next/server";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ConfirmDialog } from "@/app/(app)/agents/[id]/_components/confirm-dialog";
import {
  CHECK_AGAIN,
  createCreation,
  type CreationStore,
  hasUnsaved,
  LEFT,
  NEWER,
  NOT_USED,
  PAUSE_MS,
  promptIn,
  STUCK,
  textOf,
} from "@/app/(app)/agents/new/creation-store";
import {
  CreationView,
  NewAgent,
  Steps,
} from "@/app/(app)/agents/new/new-agent";
import { Start } from "@/app/(app)/agents/new/page";
import { StartForm } from "@/app/(app)/agents/new/start-form";
import { Button } from "@/components/ui/button";
import { db } from "@/db";
import { users } from "@/db/schema";
import { AGENT_TEMPLATES } from "@/lib/agent-templates";
import { LONGEST_PROMPT } from "@/lib/creation";
import { getAgent } from "@/server/agents/agents";
import { bakeryResponse } from "@/server/builder/bakery-response";
import {
  builderConfigured,
  BuilderError,
  generateAgent,
} from "@/server/builder/model";
import { loadCreation, STALE_MS } from "@/server/creation/creation";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, requireOrg } from "@/server/tenancy";

// The three steps as the owner uses them, with the real actions and test database; only the signed-in member
// and the model are simulated. There's no browser here, so each render also records every element, and a
// click or a key calls that element's own handler. creation-store.test.ts covers failures and other tabs.
type Props = Record<string, unknown> & { children?: ReactNode };
const seen = vi.hoisted(() => ({
  elements: [] as { type: unknown; props: Record<string, unknown> }[],
  effects: [] as (() => unknown)[],
  state: null as null | { at: number; values: unknown[] }, // keeps useState's values between renders
  ref: null as null | { used: boolean; kept?: { current: unknown } }, // keeps a render's first useRef
  url: "",
  pathname: "/agents/new",
  replace: vi.fn(),
}));
vi.mock("react/jsx-dev-runtime", async (original) => {
  const runtime = await original<{ jsxDEV: (...args: unknown[]) => unknown }>();
  return {
    ...runtime,
    jsxDEV: (type: unknown, props: Props, ...rest: unknown[]) => {
      seen.elements.push({ type, props });
      return runtime.jsxDEV(type, props, ...rest);
    },
  };
});
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return {
    ...react,
    useEffect: (effect: () => unknown) => void seen.effects.push(effect),
    useRef: (initial: unknown) => {
      if (!seen.ref || seen.ref.used) return react.useRef(initial);
      seen.ref.used = true;
      return (seen.ref.kept ??= { current: initial });
    },
    useState: (initial: unknown) => {
      if (!seen.state) return react.useState(initial);
      const { values } = seen.state;
      const i = seen.state.at++;
      if (!(i in values))
        values[i] = typeof initial === "function" ? initial() : initial;
      return [values[i], (next: unknown) => (values[i] = next)];
    },
  };
});
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  usePathname: () => seen.pathname,
  useSearchParams: () => new URLSearchParams(seen.url),
  useRouter: () => ({ replace: seen.replace }),
  redirect: (url: string) => {
    throw new Error(`redirected to ${url}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => {},
  after: vi.fn(),
}));
vi.mock("@/server/tenancy", async (original) => ({
  ...(await original<typeof import("@/server/tenancy")>()),
  requireOrg: vi.fn(),
}));
vi.mock("@/server/builder/model", async (original) => ({
  ...(await original<typeof import("@/server/builder/model")>()),
  builderConfigured: vi.fn(),
  generateAgent: vi.fn(),
}));

const DESCRIPTION = "  We're a bakery in Hyderabad. Take cake orders. ";
/** Words only in the flow and the prompt, which the browser mustn't have before the review. */
const HIDDEN = [
  "Customers can collect orders",
  "turns_off",
  "pickup_time",
  "Sweet Bakes",
];

let scope: OrgScope;
let runs: (() => Promise<void>)[];
let creation: CreationStore;

const finishRuns = () => Promise.all(runs.splice(0).map((run) => run()));
const wordsIn = (node: ReactNode): string =>
  Array.isArray(node)
    ? node.map(wordsIn).join("")
    : typeof node === "object" && node && "props" in node
      ? wordsIn((node as ReactElement<Props>).props.children)
      : typeof node === "string" || typeof node === "number"
        ? String(node)
        : "";
const plain = (html: string) =>
  html
    .replaceAll("<!-- -->", "")
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"');

/** What's on screen now, as HTML. The elements it's made of are in `seen`. */
function screen() {
  seen.elements = [];
  return plain(
    renderToStaticMarkup(
      <CreationView
        creation={creation}
        state={creation.getState()}
        configured
      />,
    ),
  );
}
function element(match: (type: unknown, props: Props) => unknown) {
  screen();
  const found = seen.elements.find(({ type, props }) => match(type, props));
  return found?.props as Props | undefined;
}
const button = (label: string) =>
  element((type, p) => type === Button && wordsIn(p.children).trim() === label);
/** The text box or select with this id. */
const box = (id: string) =>
  element(
    (_, p) => p.id === id && p.onChange && "value" in p && "className" in p,
  )!;
async function click(label: string) {
  const props = button(label);
  expect(props, `no ${label} button`).toBeDefined();
  expect(props!.disabled, `${label} is disabled`).toBeFalsy();
  await (props!.onClick as () => Promise<void>)();
}
const type = (id: string, value: string) =>
  (box(id).onChange as (e: { target: { value: string } }) => void)({
    target: { value },
  });
const choose = (value: string, checked = true) =>
  (
    element((t, p) => t === "input" && p.value === value)!.onChange as (e: {
      target: { checked: boolean };
    }) => void
  )({ target: { checked } });
const submit = () =>
  (
    element((t) => t === "form")!.onSubmit as (e: {
      preventDefault: () => void;
    }) => Promise<void>
  )({ preventDefault: vi.fn() });
/** Waits for everything sent so far. */
const settle = () =>
  vi.waitFor(() => {
    expect(hasUnsaved(creation.getState())).toBe(false);
    expect(creation.getState().saving).toBe(false);
    expect(creation.getState().acting).toBeNull();
  });
const stage = () => creation.getState().server?.stage;

/** The setup steps on screen, with those done and the current one marked. */
const setupSteps = (html: string) =>
  html
    .slice(0, html.indexOf("</nav>"))
    .split("<li ")
    .slice(1)
    .map(
      (li) =>
        `<li ${li}`.replace(/<[^>]+>/g, "").replace(/^\d/, "") +
        (li.includes('aria-current="step"') ? " *" : ""),
    );

/** What the server sends the page for this URL. */
async function serverPage(query: Record<string, string | string[]> = {}) {
  const page = (await Start({
    searchParams: Promise.resolve(query),
  })) as ReactElement<{ children: ReactElement<Props>[] }>;
  return page.props.children.find((child) => child && child.type === NewAgent)!
    .props as unknown as Parameters<typeof NewAgent>[0];
}
/** Opens the session as a refresh would, checking that nothing's shown too early. */
async function refresh() {
  const session = creation.getState().sessionId!;
  const { loaded, start } = await serverPage({ session });
  if (loaded.stage !== "review")
    for (const word of HIDDEN)
      expect(JSON.stringify(loaded)).not.toContain(word);
  creation = createCreation(session, loaded, start);
}

async function start(response = bakeryResponse()) {
  vi.mocked(generateAgent).mockResolvedValueOnce(response);
  type("description", DESCRIPTION);
  await submit();
  await vi.waitFor(() => expect(stage()).toBe("generating"));
}
/** The bakery with its first questions only. */
const asking = (count: number) => ({
  ...bakeryResponse(),
  questions: bakeryResponse().questions.slice(0, count),
});
async function toReview() {
  await start(asking(0));
  await finishRuns();
  await creation.check();
  expect(stage()).toBe("review");
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(seen, { effects: [], state: null, ref: null, url: "" });
  seen.pathname = "/agents/new";
  runs = [];
  vi.mocked(after).mockImplementation((run) => {
    runs.push(run as () => Promise<void>);
  });
  vi.mocked(builderConfigured).mockReturnValue(true);
  vi.stubGlobal("window", {
    location: { href: "http://localhost/agents/new" },
    history: { replaceState: vi.fn() },
    confirm: vi.fn(() => true),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  const [user] = await db
    .insert(users)
    .values({ name: "Asha", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  scope = { userId: user!.id, ...(await startingOrganization(user!.id)) };
  vi.mocked(requireOrg).mockResolvedValue(scope);
  creation = createCreation(null, null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the whole journey", () => {
  test("describe, answer three questions, review, edit the prompt, create, open the agent", async () => {
    expect(setupSteps(screen())).toEqual([
      "Describe, to do *",
      "Questions, to do",
      "Review and create, to do",
    ]);
    type("language", "te-IN");
    choose("sales");
    await start(asking(3));
    expect(generateAgent).not.toHaveBeenCalled(); // it runs after the reply
    let html = screen();
    expect(html).toContain("Building your agent…");
    expect(html).toContain("This can take a few minutes");
    expect(html).toContain("safe to refresh");

    await refresh();
    expect(screen()).toContain("Building your agent…");
    await finishRuns();
    await creation.check();
    expect(generateAgent).toHaveBeenCalledOnce();

    // Question 1: two options, then one is taken back.
    html = screen();
    expect(setupSteps(html)).toEqual([
      "Describe, done",
      "Questions, to do *",
      "Review and create, to do",
    ]);
    expect(html).toContain("Question 1 of 3");
    expect(button("Next")!.disabled).toBe(true);
    choose("Home delivery");
    choose("Store pickup");
    choose("Store pickup", false);
    await settle();
    await refresh();
    expect(element((_, p) => p.value === "Home delivery")!.checked).toBe(true);
    await click("Next");

    // Question 2: skipped. The skip shows after going back, and after a refresh.
    expect(screen()).toContain("Question 2 of 3");
    type("answer-text", "Maybe");
    await click("Skip");
    expect(screen()).toContain("Question 3 of 3");
    expect(button("Review Agent")!.disabled).toBe(true);
    await click("Previous");
    await refresh();
    html = screen();
    expect(html).toContain("You skipped this question.");
    expect(html).not.toContain("Maybe");
    expect(button("Next")!.disabled).toBe(true);

    // A single choice, then a different one, with text in Telugu.
    choose("No");
    choose("Yes");
    type("answer-text", "ఫోటో కేక్ 2 రోజులు");
    await click("Next");
    type("answer-text", "Cash or <b>UPI</b>");
    await click("Review Agent");

    html = screen();
    expect(setupSteps(html)).toEqual([
      "Describe, done",
      "Questions, done",
      "Review and create, to do *",
    ]);
    for (const part of [
      "Objectives",
      "Call flow",
      "Flow problems",
      "Details it collects",
      "Integrations",
      "Not confirmed yet",
    ])
      expect(html).toContain(part);
    expect(promptIn(creation.getState())).toContain("ఫోటో కేక్ 2 రోజులు");
    expect(html).toContain("&lt;b&gt;UPI&lt;/b&gt;"); // text, never HTML
    expect(html).not.toContain("<b>UPI</b>");

    const edited = `${promptIn(creation.getState())}\n\n## Extra\n- Be kind.`;
    type("agent-prompt", edited);
    await click("Create Agent");
    const { server } = creation.getState();
    if (server?.stage !== "created") throw new Error("it wasn't created");
    const agent = await getAgent(scope, server.agentId);
    expect(agent!.spec!.prompt).toBe(edited);
    expect(agent!.spec!.languages.primary).toBe("te-IN");
    expect(generateAgent).toHaveBeenCalledOnce();
    const [opening, chosen] = vi.mocked(generateAgent).mock.calls[0]!;
    expect(opening).toContain(DESCRIPTION.trim());
    expect(opening).not.toContain("Callers mostly speak");
    expect(chosen).toBe("te-IN");

    // The page opens the agent's dashboard, and never the chat. So does its URL from now on.
    seen.effects = [];
    const { sessionId } = creation.getState();
    renderToStaticMarkup(
      <Steps creation={createCreation(sessionId, server)} configured />,
    );
    vi.stubGlobal("document", { getElementById: () => null });
    seen.effects.forEach((effect) => effect());
    expect(seen.replace).toHaveBeenCalledExactlyOnceWith(
      `/agents/${server.agentId}`,
    );
    await expect(serverPage({ session: sessionId! })).rejects.toThrow(
      new Error(`redirected to /agents/${server.agentId}`),
    );
  });

  test("with no questions it goes straight to the review, and back to the description", async () => {
    await toReview();
    expect(setupSteps(screen())[1]).toBe("Questions, done");
    type("agent-prompt", "Mine");
    await click("Back to description");
    expect(stage()).toBe("prompt");
    expect(box("description").value).toBe(DESCRIPTION.trim());
    await submit();
    await settle();
    expect(generateAgent).toHaveBeenCalledOnce(); // unchanged, so no second run
    expect(promptIn(creation.getState())).toBe("Mine");
  });
});

describe("step one", () => {
  test("a returning owner sees their type, description and language, and generating again asks first", async () => {
    choose("real_estate");
    type("language", "hi-IN");
    await start(asking(1));
    await finishRuns();
    await creation.check();
    await click("Previous");
    await refresh();
    expect(element((_, p) => p.value === "real_estate")!.checked).toBe(true);
    expect(box("language").value).toBe("hi-IN");
    expect(box("description").value).toBe(DESCRIPTION.trim());

    type("description", "We're a different bakery in Pune.");
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await submit();
    expect(window.confirm).toHaveBeenCalledOnce();
    await settle().catch(() => {}); // the new description is still unsent
    expect(stage()).toBe("prompt");
    expect(runs).toHaveLength(0);
  });

  test("Not sure yet sends no language", async () => {
    await start();
    await finishRuns();
    expect(vi.mocked(generateAgent).mock.calls[0]![1]).toBeNull();
  });

  test("a failed run and a stale one both show why, and wait for Try again", async () => {
    vi.mocked(generateAgent).mockRejectedValueOnce(
      new BuilderError("The builder is busy right now."),
    );
    type("description", DESCRIPTION);
    await submit();
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    await finishRuns();
    await creation.check();
    expect(screen()).toMatch(/role="alert"[^>]*>The builder is busy right now/);
    expect(button("Generate Agent")).toBeUndefined();
    expect(wordsIn(button("Try again")!.children)).toBe("Try again");

    await submit();
    await vi.waitFor(() => expect(stage()).toBe("generating"));
    vi.useFakeTimers({ now: Date.now() + STALE_MS + 1000, toFake: ["Date"] });
    await refresh();
    expect(screen()).toContain("The builder stopped before it finished.");
    expect(button("Try again")).toBeDefined();
    expect(runs).toHaveLength(1); // only the click's
  });

  test("an invalid description shows why and keeps the text", async () => {
    type("description", "Short");
    await submit();
    await vi.waitFor(() =>
      expect(creation.getState().error).toContain("a sentence or two"),
    );
    expect(box("description").value).toBe("Short");
  });
});

describe("the server's page", () => {
  test("an unknown id keeps the id with an empty form; an invalid one starts fresh", async () => {
    const id = randomUUID();
    expect(await serverPage({ session: id })).toMatchObject({
      session: id,
      loaded: { stage: "not_found" },
      start: { type: null, description: "", language: null },
    });
    for (const session of ["nope", "", "' or 1=1"])
      expect(await serverPage({ session })).toMatchObject({
        session: null,
        loaded: { stage: "not_found" },
      });
    expect((await serverPage({ session: [id, randomUUID()] })).session).toBe(
      id,
    );
  });

  test("a link can set the type or the template, and unknown ones are ignored", async () => {
    const template = AGENT_TEMPLATES[1]!;
    const { start: filled } = await serverPage({ template: template.id });
    expect(filled).toEqual({
      type: template.type,
      description: template.prompt,
      language: null,
    });
    const both = await serverPage({ template: template.id, type: "sales" });
    expect(both.start.type).toBe("sales");
    expect(
      (await serverPage({ template: "x", type: ["bad", "sales"] })).start,
    ).toEqual({ type: null, description: "", language: null });

    creation = createCreation(null, null, filled);
    expect(box("description").value).toBe(template.prompt);
    expect(hasUnsaved(creation.getState())).toBe(false);
  });

  test("another member's session looks like a new one", async () => {
    await toReview();
    const { sessionId } = creation.getState();
    expect((await loadCreation(scope, sessionId!)).stage).toBe("review");
    vi.mocked(requireOrg).mockResolvedValue({ ...scope, userId: randomUUID() });
    expect((await serverPage({ session: sessionId! })).loaded).toEqual({
      stage: "not_found",
    });
  });
});

describe("the review", () => {
  test("the whole prompt, a label and its length are there; an edit saves, and Restore brings back the AI version", async () => {
    await toReview();
    const ai = promptIn(creation.getState());
    const html = screen();
    expect(html).toMatch(/<label[^>]* for="agent-prompt">Agent prompt</);
    expect(html).toContain(`${ai.length.toLocaleString("en-IN")} of 12,000`);
    expect(html).toMatch(/role="status"[^>]*>Saved</);
    const restore = () => element((t) => t === ConfirmDialog)!;
    expect(restore()).toMatchObject({
      label: "Restore AI version",
      disabled: true,
    });

    const full = "అ".repeat(LONGEST_PROMPT);
    type("agent-prompt", full);
    expect(screen()).toContain("12,000 of 12,000");
    expect(screen()).toMatch(/role="status"[^>]*>Saving…</);
    await settle();
    await refresh();
    expect(box("agent-prompt").value).toBe(full);

    // Two clicks on the dialog's button run its action twice.
    const restoring = restore();
    expect(restoring.disabled).toBe(false);
    const action = restoring.action as () => Promise<{ error?: string }>;
    const before = creation.getState().server as { revision: number };
    expect(await action()).toEqual({ error: undefined });
    expect(await action()).toEqual({ error: undefined });
    expect(creation.getState().server).toMatchObject({
      revision: before.revision + 1,
      edited: false,
    });
    expect(box("agent-prompt").value).toBe(ai);
  });

  test("too long or empty shows why and stops Create", async () => {
    await toReview();
    for (const [text, why] of [
      ["x".repeat(LONGEST_PROMPT + 1), "Keep the prompt to 12,000 characters"],
      ["  ", "The prompt can't be empty."],
    ] as const) {
      type("agent-prompt", text);
      const html = screen();
      expect(html).toContain('aria-invalid="true"');
      expect(html).toContain("Can't be saved yet");
      expect(html).toContain(why);
      await click("Create Agent");
      expect(stage()).toBe("review");
      expect(screen()).toMatch(
        new RegExp(`<p role="alert"[^>]*>${why.slice(0, 20)}`),
      );
    }
  });

  test("an answer changed after an edit keeps the edit and says what to do", async () => {
    await start(asking(1));
    await finishRuns();
    await creation.check();
    choose("Home delivery");
    await click("Review Agent");
    type("agent-prompt", "Mine");
    await click("Back to questions");
    choose("Home delivery", false);
    choose("Store pickup");
    await click("Review Agent");
    expect(promptIn(creation.getState())).toBe("Mine");
    expect(screen()).toContain("Your latest answers may be missing");

    await creation.restore();
    expect(promptIn(creation.getState())).toContain(
      "Customers can collect orders",
    );
    expect(screen()).not.toContain("Your latest answers may be missing");
  });
});

describe("the page around the steps", () => {
  test("another tab's newer prompt: both versions can be seen, copied and chosen", async () => {
    await toReview();
    const other = createCreation(
      creation.getState().sessionId,
      creation.getState().server,
    );
    other.edit("prompt", "Theirs");
    await vi.waitFor(
      async () => {
        expect(
          await loadCreation(scope, creation.getState().sessionId!),
        ).toMatchObject({ prompt: "Theirs" });
      },
      { timeout: PAUSE_MS * 4 },
    );

    type("agent-prompt", "Mine");
    await click("Create Agent");
    expect(stage()).toBe("review");
    let html = screen();
    expect(html).toContain(CHECK_AGAIN);
    expect(html).toContain('aria-label="Your version: Your prompt"');
    expect(html).toContain('aria-label="Copy your version: Your prompt"');
    expect(element((_, p) => p.readOnly)!.value).toBe("Mine");
    expect(box("agent-prompt").value).toBe("Theirs");

    await click("Use my version");
    await settle();
    html = screen();
    expect(html).not.toContain("Not saved:");
    expect(
      await loadCreation(scope, creation.getState().sessionId!),
    ).toMatchObject({ prompt: "Mine" });
  });

  test("while a click is handled, its buttons and fields are off", async () => {
    await start(asking(2));
    expect(button("Next")).toBeUndefined();
    await finishRuns();
    await creation.check();
    choose("Home delivery");
    await settle();
    const going = creation.next();
    expect(button("Next")!.disabled).toBe(true);
    expect(button("Skip")!.disabled).toBe(true);
    expect(button("Previous")!.disabled).toBe(true);
    expect(element((t) => t === "fieldset")!.disabled).toBe(true);
    await going;
  });

  test("a question is a labelled group that names its place, and its errors are announced", async () => {
    await start(asking(1));
    await finishRuns();
    await creation.check();
    type("answer-text", "x".repeat(1001));
    const html = screen();
    expect(html).toMatch(
      /<fieldset[^>]*><legend[^>]*><h2 id="creation-step" tabindex="-1" aria-describedby="question-progress"[^>]*>How do customers get their orders\?/,
    );
    expect(html).toContain('for="answer-text"');
    expect(html).toContain(
      'aria-describedby="answer-text-description answer-text-error"',
    );
    expect(html).toContain("An answer can have up to 1,000 characters.");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("wrap-break-word");
  });

  test("focus moves to a new step, but not when the page opens", async () => {
    const focus = vi.fn();
    const getElementById = vi.fn(() => ({ focus }));
    vi.stubGlobal("document", {
      getElementById,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      body: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    seen.ref = { used: false };
    const render = () => {
      seen.ref!.used = false;
      seen.effects = [];
      renderToStaticMarkup(<Steps creation={creation} configured />);
      const stops = seen.effects.map((effect) => effect());
      for (const stop of stops) if (typeof stop === "function") stop();
      creation.open(); // it's still on screen
    };
    creation.getInitialState = creation.getState; // what a server render reads
    render();
    render();
    expect(focus).not.toHaveBeenCalled();

    await start(asking(1));
    render();
    expect(focus).toHaveBeenCalledOnce();
    expect(getElementById).toHaveBeenCalledWith("creation-step");
    expect(screen()).toMatch(/<h2 id="creation-step" tabindex="-1"/);
    await finishRuns();
    await creation.check();
    render();
    render();
    expect(focus).toHaveBeenCalledTimes(2);
  });

  test("leaving is guarded only while something's unsaved", () => {
    const listen = vi.fn();
    const onBody = vi.fn();
    vi.stubGlobal("document", {
      getElementById: () => null,
      addEventListener: listen,
      removeEventListener: vi.fn(),
      body: { addEventListener: onBody, removeEventListener: vi.fn() },
    });
    const open = (dirty: boolean) => {
      seen.effects = [];
      listen.mockClear();
      vi.mocked(window.addEventListener).mockClear();
      onBody.mockClear();
      const opened = createCreation(null, null);
      if (dirty) {
        opened.edit("inputs", {
          type: null,
          description: "Typed",
          language: null,
        });
        opened.getInitialState = opened.getState; // what a server render reads
      }
      renderToStaticMarkup(<Steps creation={opened} configured />);
      seen.effects.forEach((effect) => effect());
      return [
        listen.mock.calls.length,
        onBody.mock.calls.length,
        vi
          .mocked(window.addEventListener)
          .mock.calls.filter(([event]) => event === "beforeunload").length,
      ];
    };
    expect(open(false)).toEqual([0, 0, 0]);
    expect(open(true)).toEqual([1, 1, 1]);
  });

  /** Opens the page, and returns its listeners and how to leave it. */
  function opened(store: CreationStore) {
    type Listener = (event: object) => void;
    const on: Record<string, Listener> = {};
    const listen = (event: string, listener: Listener, capture?: boolean) => {
      on[capture ? `${event} on its way down` : event] = listener;
    };
    vi.stubGlobal("document", {
      getElementById: () => null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      body: { addEventListener: listen, removeEventListener: vi.fn() },
    });
    Object.assign(window, { addEventListener: listen });
    store.getInitialState = store.getState; // what a server render reads
    seen.effects = [];
    renderToStaticMarkup(<Steps creation={store} configured />);
    const stops = seen.effects.map((effect) => effect());
    return {
      on,
      leave: () =>
        stops.forEach((stop) => typeof stop === "function" && stop()),
    };
  }
  /** A click that useConfirmLeave let through, so the owner chose to leave without saving. */
  const clickOn = (
    { href = "/agents", target = "" } = {},
    over: object = {},
  ) => ({
    button: 0,
    target: {
      closest: (selector: string) =>
        selector === "a[href]" && href ? { getAttribute: () => target } : null,
    },
    ...over,
  });

  test("leaving without saving gives up the edit, but other clicks and ways of leaving don't", async () => {
    await toReview();
    const down = "click on its way down";
    for (const event of [
      clickOn({ href: "" }), // not a link
      clickOn({ target: "_blank" }),
      clickOn({}, { ctrlKey: true }),
      clickOn({}, { metaKey: true }),
      clickOn({}, { shiftKey: true }),
      clickOn({}, { altKey: true }),
      clickOn({}, { button: 1 }),
    ]) {
      creation.edit("prompt", "Mine");
      const page = opened(creation);
      page.on[down]!(event);
      expect(creation.getState().abandoned).toBe(false);
      page.leave();
    }

    const before = await loadCreation(scope, creation.getState().sessionId!);
    creation.edit("prompt", "Given up");
    const page = opened(creation);
    page.on[down]!(clickOn());
    expect(creation.getState().abandoned).toBe(true);
    page.leave();
    opened(creation); // Next kept the page, and the owner comes back to it
    await vi.waitFor(() =>
      expect(creation.getState().aside).toMatchObject([{ why: LEFT }]),
    );
    const html = screen();
    expect(html).toContain(LEFT);
    expect(html).toContain("Use my version");
    expect(element((_, p) => p.readOnly)!.value).toBe("Given up");
    expect(
      await loadCreation(scope, creation.getState().sessionId!),
    ).toMatchObject({ prompt: (before as { prompt: string }).prompt });
  });

  test("a page the browser keeps is left when it's hidden, and opened again when it's shown", () => {
    const store = createCreation(null, null);
    const calls: string[] = [];
    store.open = () => {
      calls.push("open");
      return () => void calls.push("leave");
    };
    store.abandon = () => void calls.push("abandon");
    const page = opened(store);
    page.on.pageshow!({ persisted: false }); // a normal load, which is open already
    expect(calls).toEqual(["open"]);
    page.on.pagehide!({});
    page.on.pageshow!({ persisted: true });
    expect(calls.slice(1)).toEqual(["abandon", "leave", "open"]);
    page.leave();
    expect(calls.at(-1)).toBe("leave");
  });

  test("a stuck page says so on every step, beside its buttons, and its fields still work", async () => {
    type("description", DESCRIPTION);
    const check = () => {
      creation.setState({ stopped: STUCK, acting: null });
      const html = screen();
      creation.setState({ stopped: null });
      return html;
    };
    const alert = new RegExp(`role="alert"[^>]*>${STUCK}`);
    expect(check()).toMatch(alert);
    await start(asking(1));
    expect(check()).toMatch(alert);
    await finishRuns();
    await creation.check();
    expect(check()).toMatch(alert);
    choose("Home delivery");
    await click("Review Agent");
    expect(check()).toMatch(alert);
    expect(box("agent-prompt").disabled).toBe(false);
  });

  test("a single choice can be cleared, which keeps the typed text and is saved like a choice", async () => {
    const response = asking(2);
    response.questions.reverse(); // the single choice first
    await start(response);
    await finishRuns();
    await creation.check();
    expect(button("Clear choice")).toBeUndefined();
    type("answer-text", "Ask the owner");
    choose("Yes");
    await settle();
    expect(button("Clear choice")).toMatchObject({
      variant: "ghost",
      size: "sm",
    });

    // The button goes away once it's used, so focus moves to the first option.
    const focus = vi.fn();
    const querySelector = vi.fn(() => ({ focus }));
    const closest = vi.fn(() => ({ querySelector }));
    (button("Clear choice")!.onClick as (e: unknown) => void)({
      currentTarget: { closest },
    });
    expect(closest).toHaveBeenCalledWith("fieldset");
    expect(querySelector).toHaveBeenCalledWith("input");
    expect(focus).toHaveBeenCalledOnce();
    expect(creation.getState().saving || hasUnsaved(creation.getState())).toBe(
      true,
    );
    await settle();
    await refresh();
    expect(button("Clear choice")).toBeUndefined();
    expect(element((_, p) => p.value === "Yes")!.checked).toBe(false);
    expect(box("answer-text").value).toBe("Ask the owner");
    expect(creation.getState().server).toMatchObject({
      answers: {
        custom_cakes: { skipped: false, options: [], text: "Ask the owner" },
      },
    });

    // With several choices, each one can be unticked instead.
    await click("Next");
    choose("Home delivery");
    expect(button("Clear choice")).toBeUndefined();
  });

  test("two tabs, with the server's own revisions: the description that isn't used is kept", async () => {
    const YOURS = "We're a florist in Pune. Take orders.";
    /** A tab that's open at the description when the other one generates from something else. */
    async function twoTabs() {
      creation = createCreation(null, null);
      vi.mocked(generateAgent)
        .mockRejectedValueOnce(new BuilderError("The builder is busy."))
        .mockResolvedValueOnce(asking(1));
      type("description", DESCRIPTION);
      await submit();
      await vi.waitFor(() => expect(runs).toHaveLength(1));
      await finishRuns();
      await creation.check();
      const { sessionId, server } = creation.getState();
      expect(server).toMatchObject({ stage: "prompt", revision: 2 });
      const other = createCreation(sessionId, server);
      creation.edit("inputs", {
        type: "sales",
        description: YOURS,
        language: "hi-IN",
      });
      await other.generate();
      expect(other.getState().server).toMatchObject({
        stage: "generating",
        revision: 3, // just what this tab's own run would have
      });
    }
    const expectKept = () => {
      const { aside } = creation.getState();
      expect(aside).toMatchObject([
        { why: NOT_USED, value: { type: "sales", language: "hi-IN" } },
      ]);
      expect(textOf(aside[0]!)).toBe(YOURS);
      const html = screen();
      expect(html).toContain(`aria-label="Your version: Your description"`);
      expect(html).toContain(NOT_USED);
      expect(html).toMatch(/aria-label="Copy your version/);
    };

    await twoTabs(); // case A: still generating, so this tab joins it
    await creation.generate();
    expect(creation.getState().server).toMatchObject({
      stage: "generating",
      revision: 3,
      inputs: { description: DESCRIPTION.trim() },
    });
    expectKept();
    expect(runs).toHaveLength(1);
    await finishRuns();
    await creation.check();
    expect(stage()).toBe("questions");
    expectKept();

    await twoTabs(); // case B: it has finished, so this tab is refused
    await finishRuns();
    await creation.generate();
    expect(stage()).toBe("questions");
    expectKept();
    expect(screen()).toContain(NEWER);
    expect(runs).toHaveLength(0);
  });

  test("the URL's session decides what shows: a new one starts fresh, and the first Generate keeps its form", async () => {
    seen.state = { at: 0, values: [] };
    const page = () => {
      seen.state!.at = 0;
      const render = () =>
        NewAgent({
          session: null,
          loaded: { stage: "not_found" },
          start: { type: null, description: "", language: null },
          configured: true,
        }) as ReactElement<{ creation: CreationStore }>;
      render(); // as React does when a render changes state, it's rendered again
      seen.state!.at = 0;
      return render().props.creation;
    };
    const first = page();
    first.edit("inputs", {
      type: null,
      description: "We sell cakes",
      language: null,
    });
    const id = randomUUID();
    first.setState({ sessionId: id }); // Generate sets this just before the URL
    expect(page()).toBe(first);
    seen.url = `session=${id}`;
    expect(page()).toBe(first);

    // Hidden behind another page, whose URL has no session.
    seen.pathname = "/agents";
    seen.url = "";
    expect(page()).toBe(first);

    seen.pathname = "/agents/new"; // the New agent link
    const fresh = page();
    expect(fresh).not.toBe(first);
    expect(fresh.getState()).toMatchObject({
      sessionId: null,
      edits: { inputs: { value: { description: "" } } },
    });

    seen.url = `session=${id}`; // the browser's Back: loaded again, not from the old render
    expect(page().getState()).toMatchObject({ sessionId: id, server: null });
    seen.url = "session=nope";
    expect(page().getState().sessionId).toBeNull();
  });

  test("the setup steps and the form can't be used until the builder is set up", async () => {
    const html = plain(
      renderToStaticMarkup(
        <CreationView
          creation={creation}
          state={creation.getState()}
          configured={false}
        />,
      ),
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Generate Agent/);
    expect(element((t) => t === StartForm)).toBeDefined();
  });
});
