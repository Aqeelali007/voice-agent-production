import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import type { Input } from "@/components/ui/input";

import { AddCredits } from "./add-credits";

// No browser here: the custom amount field's props are kept to call its handlers, and every state
// setter is one spy, so a handler's effect on the chosen pack shows as setChoice("custom").
const seen = vi.hoisted(() => ({
  field: {} as ComponentProps<typeof Input>,
  set: undefined as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock("@/components/ui/input", () => ({
  Input: (props: ComponentProps<typeof Input>) => {
    seen.field = props;
    return null;
  },
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  seen.set = vi.fn();
  return { ...react, useState: (initial: unknown) => [initial, seen.set] };
});

describe("add credits", () => {
  renderToStaticMarkup(<AddCredits />);

  test("tabbing through the custom amount keeps the chosen pack", () => {
    expect(seen.field.onFocus).toBeUndefined();
    (seen.field.onBlur as unknown as () => void)();
    expect(seen.set).not.toHaveBeenCalledWith("custom");
  });

  test("when paying isn't offered it says why, and the button can't be pressed", () => {
    const html = renderToStaticMarkup(
      <AddCredits unavailable="Payments aren't set up yet." />,
    );
    expect(html).toContain("Payments aren&#x27;t set up yet.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Pay with Razorpay/);
  });

  test("typing an amount picks Custom", () => {
    (seen.field.onChange as unknown as (e: unknown) => void)({
      target: { value: "1500" },
    });
    expect(seen.set).toHaveBeenCalledWith("custom");
  });
});
