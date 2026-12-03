import type { ReactElement, ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { CallsView, type CallRow, SORTS } from "./calls-view";

const hookState = vi.hoisted(() => ({
  cursor: 0,
  values: [] as unknown[],
  setters: [] as ((value: unknown) => void)[],
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useId: () => `client-id-${hookState.cursor}`,
    useMemo: (create: () => unknown) => create(),
    useState: (initial: unknown) => {
      const index = hookState.cursor++;
      if (!(index in hookState.values)) hookState.values[index] = initial;
      if (!hookState.setters[index]) {
        hookState.setters[index] = (next: unknown) => {
          hookState.values[index] =
            typeof next === "function"
              ? (next as (current: unknown) => unknown)(hookState.values[index])
              : next;
        };
      }
      return [hookState.values[index], hookState.setters[index]] as const;
    },
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/calls",
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/ui/native-select", () => ({
  NativeSelect: "select",
  NativeSelectOption: "option",
}));

const rows: CallRow[] = [
  {
    id: "older",
    agent: "Reception",
    version: 1,
    user: "Asha",
    kind: "Phone call",
    phone: true,
    result: "Ended by the agent",
    outcome: "ended",
    when: "20 Nov 2026, 09:00",
    startedAt: 100,
    seconds: 30,
    length: "30 sec",
    language: "English",
  },
  {
    id: "newer",
    agent: "Support",
    version: 2,
    user: "Ravi",
    kind: "Phone call",
    phone: true,
    result: "Handed to a person",
    outcome: "handoff",
    when: "21 Nov 2026, 10:00",
    startedAt: 200,
    seconds: 180,
    length: "3 min",
    language: "Hindi",
  },
];

type TestElement = ReactElement<{ children?: ReactNode }>;

function element(node: ReactNode): TestElement {
  if (!node || typeof node !== "object" || !("props" in node)) {
    throw new Error("Expected a React element");
  }
  return node as TestElement;
}

function visit(
  node: ReactNode,
  match: (node: TestElement) => boolean,
): TestElement | null {
  if (!node || typeof node !== "object" || !("props" in node)) return null;
  const current = node as TestElement;
  if (match(current)) return current;

  const children = current.props.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = visit(child, match);
    if (found) return found;
  }
  return null;
}

function text(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  return text((node as TestElement).props.children);
}

function renderClientView() {
  hookState.cursor = 0;
  return CallsView({
    rows,
    filters: <form>Filters</form>,
    notes: null,
    detail: null,
  });
}

beforeEach(() => {
  hookState.cursor = 0;
  hookState.values = [];
  hookState.setters = [];
});

describe("CallsView client interactions", () => {
  test("renders every sort option and re-renders the selected sort path", () => {
    expect(Object.keys(SORTS)).toEqual([
      "newest",
      "oldest",
      "longest",
      "shortest",
    ]);

    const firstRender = renderClientView();
    const sortSelect = visit(firstRender, (node) => node.type === "select");
    expect(sortSelect).not.toBeNull();

    const onChange = (
      element(sortSelect).props as {
        onChange: (event: { target: { value: string } }) => void;
      }
    ).onChange;
    expect(() => onChange({ target: { value: "oldest" } })).not.toThrow();

    const secondRender = renderClientView();
    const caption = visit(secondRender, (node) => node.type === "caption");
    expect(caption).not.toBeNull();
    expect(text(caption)).toContain("oldest first");
    expect(text(caption)).toContain("Select a call to see its details.");
  });
});
