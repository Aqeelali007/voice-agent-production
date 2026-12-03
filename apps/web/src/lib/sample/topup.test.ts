import { expect, test } from "vitest";

import { formatRupees } from "./topup";

test("formatRupees groups the Indian way", () => {
  expect(formatRupees(100000)).toBe("₹1,00,000");
  expect(formatRupees(1180)).toBe("₹1,180");
});
