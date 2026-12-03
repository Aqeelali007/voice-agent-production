import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { saveRulesAction } from "@/app/(app)/agents/[id]/training/actions";
import { RulesEditor } from "@/app/(app)/agents/[id]/training/rules-editor";

// There's no browser here: the editor's state is kept between renders, and a click calls the button's handler.
const hooks = vi.hoisted(() => ({
  at: 0,
  values: [] as unknown[],
  saving: false,
  work: Promise.resolve() as Promise<unknown>,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: () => {},
  useRef: () => ({ current: null }),
  useState: (initial: unknown) => {
    const i = hooks.at++;
    if (!(i in hooks.values)) hooks.values[i] = initial;
    return [
      hooks.values[i],
      (next: unknown) => {
        hooks.values[i] =
          typeof next === "function" ? next(hooks.values[i]) : next;
      },
    ];
  },
  useTransition: () => [
    hooks.saving,
    (work: () => Promise<void>) => {
      hooks.saving = true;
      hooks.work = work().finally(() => (hooks.saving = false));
    },
  ],
}));
vi.mock("react-dom", async (original) => ({
  ...(await original<typeof import("react-dom")>()),
  flushSync: (work: () => void) => work(),
}));
vi.mock("@/app/(app)/agents/[id]/training/actions", () => ({
  saveRulesAction: vi.fn(),
}));

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
/** The elements as they'd be rendered, with our own small components replaced by what they return. */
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
const words = (node: ReactNode): string =>
  Array.isArray(node)
    ? node.map(words).join("")
    : typeof node === "object" && node && "props" in node
      ? words((node as El).props.children)
      : typeof node === "string"
        ? node
        : "";
function find(node: ReactNode, match: (el: El) => boolean): El | undefined {
  if (Array.isArray(node))
    return node.map((n) => find(n as ReactNode, match)).find(Boolean);
  if (typeof node !== "object" || !node || !("props" in node)) return undefined;
  const el = node as El;
  return match(el) ? el : find(el.props.children, match);
}

let rules: string[]; // the page's, from the server
function editor() {
  const render = () => {
    hooks.at = 0;
    return RulesEditor({ agentId: "agent-1", rules });
  };
  render(); // as React does when a render changes state, it's rendered again
  return expand(render());
}
const rule = (i: number) =>
  find(editor(), (el) => el.props.id === `rule-${i}`)?.props.value;
const type = (i: number, value: string) =>
  (
    find(editor(), (el) => el.props.id === `rule-${i}`)!.props.onChange as (
      e: unknown,
    ) => void
  )({ target: { value } });
const button = (label: string) =>
  find(editor(), (el) => Boolean(el.props.onClick) && words(el) === label);
const click = (label: string) => (button(label)!.props.onClick as () => void)();
const status = () =>
  words(find(editor(), (el) => el.props.role === "status") ?? null);

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(hooks, { at: 0, values: [], saving: false });
  rules = ["Old."];
});

describe("the rules in Training", () => {
  test("a save names the rules it was edited from, and the next one starts from what was saved", async () => {
    type(0, "New.");
    vi.mocked(saveRulesAction).mockResolvedValueOnce({
      problems: 0,
      rules: ["New."],
    });
    click("Save rules");
    await hooks.work;
    expect(saveRulesAction).toHaveBeenLastCalledWith(
      "agent-1",
      ["New."],
      ["Old."],
    );
    expect(status()).toBe("Saved");

    type(0, "Newer.");
    vi.mocked(saveRulesAction).mockResolvedValueOnce({
      problems: 0,
      rules: ["Newer."],
    });
    click("Save rules");
    await hooks.work;
    expect(saveRulesAction).toHaveBeenLastCalledWith(
      "agent-1",
      ["Newer."],
      ["New."],
    );
  });

  test("rules that change elsewhere during edits aren't taken as the ones these were edited from", async () => {
    type(0, "Mine.");
    rules = ["Old.", "Approved improvement."];
    expect(rule(0)).toBe("Mine.");
    vi.mocked(saveRulesAction).mockResolvedValueOnce({
      error: "Not saved: the rules were changed somewhere else.",
      newer: rules,
    });
    click("Save rules");
    await hooks.work;
    expect(saveRulesAction).toHaveBeenLastCalledWith(
      "agent-1",
      ["Mine."],
      ["Old."],
    );
  });

  test("without edits, rules changed elsewhere show, and a change during a save shows after it", async () => {
    rules = ["Theirs."];
    expect(rule(0)).toBe("Theirs.");

    type(0, "Mine.");
    let reply!: (outcome: { problems: number; rules: string[] }) => void;
    vi.mocked(saveRulesAction).mockReturnValueOnce(
      new Promise((resolve) => (reply = resolve)),
    );
    click("Save rules");
    rules = ["Mine.", "And theirs."]; // the page's refresh arrives before the reply
    expect(rule(1)).toBeUndefined();
    reply({ problems: 0, rules: ["Mine."] });
    await hooks.work;
    expect(rule(1)).toBe("And theirs.");
  });

  test.each(["Keep my version", "Use the saved version"])(
    "newer rules are shown beside these until the owner chooses: %s",
    async (choice) => {
      vi.mocked(saveRulesAction).mockResolvedValueOnce({
        error: "Not saved: the rules were changed somewhere else.",
        newer: ["Theirs.", "Also theirs."],
      });
      type(0, "Mine.");
      click("Save rules");
      await hooks.work;
      expect(rule(0)).toBe("Mine.");
      expect(words(editor())).toContain("Also theirs.");
      expect(status()).toContain("changed somewhere else");
      expect(button("Save rules")!.props.disabled).toBe(true);

      click(choice);
      expect(words(editor())).not.toContain("Choose which version");
      expect(saveRulesAction).toHaveBeenCalledOnce();
      if (choice === "Use the saved version") {
        expect([rule(0), rule(1)]).toEqual(["Theirs.", "Also theirs."]);
        expect(button("Save rules")!.props.disabled).toBe(true);
        return;
      }
      expect(rule(0)).toBe("Mine.");
      vi.mocked(saveRulesAction).mockResolvedValueOnce({
        problems: 0,
        rules: ["Mine."],
      });
      click("Save rules");
      await hooks.work;
      expect(saveRulesAction).toHaveBeenLastCalledWith(
        "agent-1",
        ["Mine."],
        ["Theirs.", "Also theirs."],
      );
    },
  );

  test("newer rules that are empty say so, and can be used", async () => {
    vi.mocked(saveRulesAction).mockResolvedValueOnce({
      error: "Not saved: the rules were changed somewhere else.",
      newer: [],
    });
    type(0, "Mine.");
    click("Save rules");
    await hooks.work;
    expect(words(editor())).toContain("No rules");
    click("Use the saved version");
    expect(rule(0)).toBe("");
  });

  test("a failed request keeps the rules and says they may not be saved, and saving again works", async () => {
    vi.mocked(saveRulesAction).mockRejectedValueOnce(
      new TypeError("Failed to fetch"),
    );
    type(0, "Mine.");
    click("Save rules");
    await expect(hooks.work).resolves.toBeUndefined(); // or React would show its error page
    expect(rule(0)).toBe("Mine.");
    expect(status()).toContain("may not be saved");
    expect(saveRulesAction).toHaveBeenCalledOnce();
    expect(button("Save rules")!.props.disabled).toBe(false);
  });

  test("when signed out, it keeps the rules and says to sign in again", async () => {
    vi.mocked(saveRulesAction).mockRejectedValueOnce(
      Object.assign(new Error("NEXT_REDIRECT"), {
        digest: "NEXT_REDIRECT;push;/sign-in;307;",
      }),
    );
    type(0, "Mine.");
    click("Save rules");
    await expect(hooks.work).resolves.toBeUndefined();
    expect(rule(0)).toBe("Mine.");
    expect(status()).toContain("sign in again");
  });
});
