import { describe, expect, test } from "vitest";

import { buttonVariants } from "./button";

describe("buttonVariants", () => {
  test("uses semantic tones and visible keyboard focus styles", () => {
    const classes = buttonVariants({ variant: "default", size: "default" });

    expect(classes).toContain("bg-primary");
    expect(classes).toContain("focus-visible:ring-ring/40");
    expect(classes).toContain("motion-reduce:transition-none");
  });

  test("provides a compact, token-driven destructive action", () => {
    const classes = buttonVariants({ variant: "destructive", size: "sm" });

    expect(classes).toContain("text-destructive");
    expect(classes).toContain("rounded-lg");
    expect(classes).not.toContain("px-[");
  });
});
