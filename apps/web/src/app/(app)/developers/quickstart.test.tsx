import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { Quickstart } from "./quickstart";

describe("developer quickstart", () => {
  test("uses an obviously fake key and the placeholder base URL", () => {
    const html = renderToStaticMarkup(<Quickstart />);
    expect(html).toContain("sk_sample_");
    expect(html).toContain("api.example.com");
    expect(html).not.toMatch(/sk_(live|test)_/);
  });
});
