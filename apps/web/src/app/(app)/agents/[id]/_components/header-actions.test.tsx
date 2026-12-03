import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { EmployeeHeaderActions, MoreMenu } from "./header-actions";

const hookState = vi.hoisted(() => ({
  values: [] as unknown[],
  cursor: 0,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = hookState.cursor++;
      if (!(index in hookState.values)) hookState.values[index] = initial;
      return [
        hookState.values[index],
        (value: unknown) => {
          hookState.values[index] = value;
        },
      ];
    },
    useTransition: () => [false, (callback: () => unknown) => callback()],
  };
});

vi.mock("@/app/(app)/agents/actions", () => ({
  duplicateAgentAction: vi.fn(),
}));

beforeEach(() => {
  hookState.values = [];
  hookState.cursor = 0;
});

type TestElement = ReactElement<{
  children?: ReactNode;
  onClick?: () => void | Promise<void>;
  role?: string;
}>;

function elements(node: ReactNode): TestElement[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  const element = node as TestElement;
  return [element, ...elements(element.props.children)];
}

function renderMenu() {
  hookState.cursor = 0;
  return MoreMenu({ agentId: "agent-1" });
}

describe("EmployeeHeaderActions", () => {
  test("keeps results, rehearsal and more actions at mobile-safe geometry", () => {
    const html = renderToStaticMarkup(
      <EmployeeHeaderActions agentId="agent-1" />,
    );

    expect(html).toContain('aria-label="Employee actions"');
    expect(html).toContain('href="/calls?agent=agent-1"');
    expect(html).toContain('href="/agents/agent-1/test"');
    expect(html).toContain("Rehearse");
    expect(html).toContain('aria-label="More actions"');
    expect(html).toContain("grid-cols-2");
    expect(html).toContain("min-w-0");
    expect(html).toContain("w-full");
  });

  test("shows the employee ID visibly when clipboard copy fails", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const initial = renderMenu();
    const copyItem = elements(initial).find(
      (element) =>
        typeof element.props.onClick === "function" &&
        element.props.children?.toString().includes("Copy employee ID"),
    );
    expect(copyItem).toBeDefined();
    const copy = copyItem!.props.onClick;
    expect(copy).toBeDefined();

    await copy!();

    const updated = elements(renderMenu()).find(
      (element) => element.props.role === "status",
    );
    const html = renderToStaticMarkup(updated!);
    expect(writeText).toHaveBeenCalledWith("agent-1");
    expect(html).toContain("Couldn&#x27;t copy. The employee ID is agent-1");
    expect(html).toContain('class="text-destructive"');
    expect(html).not.toContain("sr-only");

    vi.unstubAllGlobals();
  });
});
