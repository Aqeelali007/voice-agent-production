import {
  Children,
  isValidElement,
  Suspense,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { AGENT_STATUSES, STATUS_INFO } from "@/server/agents/lifecycle";
import { requireOrg } from "@/server/tenancy";

import Page from "./page";
import { ProtectedUiKit } from "./protected-ui-kit";

const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};

vi.mock("@/server/tenancy", () => ({
  requireOrg: vi.fn(),
}));

describe("UI kit", () => {
  beforeEach(() => {
    vi.mocked(requireOrg).mockReset();
    vi.mocked(requireOrg).mockResolvedValue(scope);
  });

  test("does not render when the organization requirement rejects", async () => {
    vi.mocked(requireOrg).mockRejectedValueOnce(new Error("unauthenticated"));

    await expect(ProtectedUiKit()).rejects.toThrow("unauthenticated");
  });

  test("keeps the protected content behind a suspense boundary", () => {
    const page = Page() as ReactElement<{ children: ReactNode }>;
    const [, pageBody] = Children.toArray(page.props.children) as ReactElement<{
      children: ReactNode;
    }>[];
    const boundary = pageBody.props.children as ReactElement<{
      children: ReactElement;
    }>;

    expect(isValidElement(boundary)).toBe(true);
    expect(boundary.type).toBe(Suspense);
    expect(boundary.props.children.type).toBe(ProtectedUiKit);
    expect(requireOrg).not.toHaveBeenCalled();
  });

  test("documents foundations, navigation, buttons and representative components", async () => {
    const html = renderToStaticMarkup(await ProtectedUiKit());

    expect(html).toContain("Foundations");
    expect(html).toContain("Application navigation");
    expect(html).toContain("Buttons");
    expect(html).toContain("Agent operational status");
    expect(html).toContain("Call session state");
  });

  test("shows statuses from the production lifecycle and all console states", async () => {
    const html = renderToStaticMarkup(await ProtectedUiKit());

    for (const status of AGENT_STATUSES) {
      expect(html).toContain(STATUS_INFO[status].label);
    }
    for (const state of ["idle", "starting", "live", "ended"]) {
      expect(html).toContain(`data-state="${state}"`);
    }
  });

  test("labels examples as reference states rather than live runtime data", async () => {
    const html = renderToStaticMarkup(await ProtectedUiKit());

    expect(html).toContain("Reference states only");
  });

  test("clears the mobile support dock when fully scrolled", async () => {
    const html = renderToStaticMarkup(await ProtectedUiKit());

    expect(html).toContain("pb-16 md:pb-6");
  });
});
