import { describe, expect, test } from "vitest";

import { withLanguage } from "./language";

describe("language sentence", () => {
  test("adds it after the description", () => {
    expect(withLanguage("We run a clinic.", "Hindi")).toBe(
      "We run a clinic.\n\nCallers mostly speak Hindi.",
    );
  });

  test("is the whole text when there is no description yet", () => {
    expect(withLanguage("", "Telugu")).toBe("Callers mostly speak Telugu.");
  });

  test("replaces the earlier choice instead of adding another", () => {
    const once = withLanguage("We run a clinic.", "Hindi");
    expect(withLanguage(once, "English")).toBe(
      "We run a clinic.\n\nCallers mostly speak English.",
    );
  });

  test("removes it when no language is chosen, leaving the user's words alone", () => {
    expect(withLanguage(withLanguage("We run a clinic.", "Hindi"), null)).toBe(
      "We run a clinic.",
    );
    expect(withLanguage("Callers mostly speak French.", null)).toBe(
      "Callers mostly speak French.",
    );
  });
});
