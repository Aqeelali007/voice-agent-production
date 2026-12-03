import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { AppShell } from "./app-shell";
import type { ShellData } from "./load-shell";
import { ALL_PAGES } from "./nav";

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents/a1/voice",
  useRouter: () => ({ push: () => {} }),
}));

/** A promise React reads without suspending, as if it had already streamed in. */
function streamed(data: ShellData | null) {
  return Object.assign(Promise.resolve(data), {
    status: "fulfilled",
    value: data,
  });
}

const data: ShellData = {
  workspace: "Smile Care Dental",
  name: "Asha Rao",
  email: "asha@example.com",
  agents: [
    { id: "a1", name: "Front desk" },
    { id: "a2", name: "Reminders" },
  ],
  onCalls: 3,
  creditPaise: 123_400,
};

describe("app shell", () => {
  const html = renderToStaticMarkup(
    <AppShell shell={streamed(data)}>
      <p>page content</p>
    </AppShell>,
  );

  test("links to every page in the sidebar, and renders the page", () => {
    for (const { href } of ALL_PAGES) expect(html).toContain(`href="${href}"`);
    expect(html).toContain("page content");
  });

  test("shows the workspace, the signed-in email, the agents and the live count", () => {
    expect(html).toContain("Smile Care Dental");
    expect(html).toContain("asha@example.com");
    expect(html).toContain('href="/agents/a1"');
    expect(html).toContain('href="/agents/a2"');
    expect(html).toContain("3 on calls");
  });

  test("highlights the current section and agent", () => {
    const link = (href: string) =>
      html.match(new RegExp(`<a [^>]*href="${href}"[^>]*>`))?.[0];
    expect(link("/agents")).toContain(`data-active=""`);
    expect(link("/agents/a1")).toContain(`data-active=""`);
    expect(link("/agents/a2")).not.toContain(`data-active=""`);
    expect(link("/calls")).not.toContain(`data-active=""`);
  });

  test("labels its icon-only controls and shows the real credit balance", () => {
    for (const label of [
      "Dark mode",
      "Notifications",
      "Help",
      "Support and feedback",
      "Open assistant",
    ])
      expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain("1,234</span>"); // the real credit balance, from the shell data
  });

  test("still renders, with less, when the shell data failed to load", () => {
    const empty = renderToStaticMarkup(
      <AppShell shell={streamed(null)}>
        <p>page content</p>
      </AppShell>,
    );
    expect(empty).toContain("page content");
    expect(empty).toContain('href="/dashboard"');
    expect(empty).not.toContain("asha@example.com");
  });
});
