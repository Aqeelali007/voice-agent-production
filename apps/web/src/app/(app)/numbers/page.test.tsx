import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import NumbersPage from "./page";

// The page is Settings' former Phone line section (tested in settings/phone-line.test.tsx) plus what we enforce.
vi.mock("@/app/(app)/settings/phone-line", () => ({
  PhoneLine: () => <p>The workspace&apos;s phone line</p>,
}));

vi.mock("@/app/(app)/settings/voicelink-line", () => ({
  VoicelinkLine: () => <p>VoiceLink numbers</p>,
}));

describe("Phone numbers", () => {
  const html = renderToStaticMarkup(<NumbersPage />);

  test("shows the workspace's phone line, not sample numbers", () => {
    expect(html).toContain("The workspace&#x27;s phone line");
    expect(html).not.toContain("Sample data");
    expect(html).not.toContain("/month");
  });

  test("claims only the rules the code enforces", () => {
    expect(html).toContain("consent");
    expect(html).not.toMatch(/do-not-call|9 am|recorded|Calls at once/i);
  });
});
