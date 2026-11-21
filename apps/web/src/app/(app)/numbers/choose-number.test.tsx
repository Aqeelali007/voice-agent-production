import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { Quickstart } from "@/app/(app)/developers/quickstart";
import { NUMBERS_PAGE } from "@/lib/sample/numbers";

import { ChooseNumber } from "./choose-number";

describe("choose a number", () => {
  const html = renderToStaticMarkup(<ChooseNumber />);

  test("lists the first page of mobile numbers with a monthly price, and offers more", () => {
    // one price per number (the Mobile | Landline switch is radios too, so count prices)
    expect(html.match(/\/month/g)).toHaveLength(NUMBERS_PAGE);
    expect(html).toContain("Load more");
  });

  test("Next stays disabled until a number is picked", () => {
    const next = /<button[^>]*>Next/.exec(html)?.[0];
    expect(next).toContain("disabled");
  });
});

describe("developer quickstart", () => {
  test("uses an obviously fake key and the placeholder base URL", () => {
    const html = renderToStaticMarkup(<Quickstart />);
    expect(html).toContain("sk_sample_");
    expect(html).toContain("api.example.com");
    expect(html).not.toMatch(/sk_(live|test)_/);
  });
});
