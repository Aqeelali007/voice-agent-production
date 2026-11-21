import { describe, expect, test } from "vitest";

import { CUSTOM_TOPUP, SAMPLE_PACKS } from "./data";
import { customAmountError, formatRupees, topUpQuote } from "./topup";

const pack = (id: string) => SAMPLE_PACKS.find((p) => p.id === id)!;

describe("customAmountError", () => {
  test("asks for an amount when there's none", () => {
    expect(customAmountError("")).toBe("Enter an amount.");
    expect(customAmountError("   ")).toBe("Enter an amount.");
  });

  test("whole rupees only", () => {
    expect(customAmountError("250.5")).toBe("Enter a whole number of rupees.");
    expect(customAmountError("abc")).toBe("Enter a whole number of rupees.");
    expect(customAmountError("-300")).toBe("Enter a whole number of rupees.");
  });

  test("between the minimum and maximum, both included", () => {
    expect(customAmountError(String(CUSTOM_TOPUP.min - 1))).toBe(
      "The smallest top-up is ₹200.",
    );
    expect(customAmountError(String(CUSTOM_TOPUP.min))).toBeUndefined();
    expect(customAmountError(String(CUSTOM_TOPUP.max))).toBeUndefined();
    expect(customAmountError(String(CUSTOM_TOPUP.max + 1))).toBe(
      "The largest top-up is ₹1,00,000.",
    );
    expect(customAmountError(" 1,500 ")).toBeUndefined(); // commas and spaces as people type them
  });
});

describe("topUpQuote", () => {
  test("a pack: its credits and bonus, talk time at the tier's price, and 18% GST", () => {
    const quote = topUpQuote({ kind: "pack", pack: pack("p1000") }, "Standard");
    expect(quote).toEqual({
      valid: true,
      rupees: 1000,
      credits: 1000,
      bonus: 50,
      minutes: 175, // 1050 credits at 6 a minute
      tax: 180,
      total: 1180,
    });
  });

  test("talk time recalculates for Premium", () => {
    expect(topUpQuote({ kind: "pack", pack: pack("p1000") }, "Premium").minutes).toBe(116); // 1050 / 9, rounded down
    expect(topUpQuote({ kind: "pack", pack: pack("p500") }, "Premium").minutes).toBe(55);
  });

  test("a custom amount: one credit a rupee, no bonus", () => {
    expect(topUpQuote({ kind: "custom", input: "750" }, "Standard")).toEqual({
      valid: true,
      rupees: 750,
      credits: 750,
      bonus: 0,
      minutes: 125,
      tax: 135,
      total: 885,
    });
  });

  test("an invalid custom amount is invalid, with its message and nothing to pay", () => {
    expect(topUpQuote({ kind: "custom", input: "50" }, "Standard")).toEqual({
      valid: false,
      error: "The smallest top-up is ₹200.",
      rupees: 0,
      credits: 0,
      bonus: 0,
      minutes: 0,
      tax: 0,
      total: 0,
    });
  });
});

test("formatRupees groups the Indian way", () => {
  expect(formatRupees(100000)).toBe("₹1,00,000");
  expect(formatRupees(1180)).toBe("₹1,180");
});
