import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { CALL_SESSION_STATES, CallSessionState } from "./call-session-state";

describe("CallSessionState", () => {
  test.each(CALL_SESSION_STATES)(
    "represents the test console %s state",
    (state) => {
      const html = renderToStaticMarkup(<CallSessionState state={state} />);

      expect(html).toContain(`data-state="${state}"`);
      expect(html).toContain('role="status"');
    },
  );

  test("gives live state a motion-safe presentation", () => {
    const html = renderToStaticMarkup(<CallSessionState state="live" />);

    expect(html).toContain("Call live");
    expect(html).toContain("motion-safe:animate-pulse");
  });
});
