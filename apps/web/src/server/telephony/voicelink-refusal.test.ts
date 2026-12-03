import { expect, test } from "vitest";

import { reasonsIn, refusalOf } from "./voicelink";

test("VoiceLink's reason is found wherever the reply puts it, and an echoed request is not taken as one", () => {
  const bag = { channel_count: ["Not enough channels."] };
  expect(reasonsIn({ message: "Invalid.", errors: bag }).errors).toEqual(bag);
  expect(
    reasonsIn({ status: false, message: "Invalid.", data: bag }).errors,
  ).toEqual(bag);
  expect(reasonsIn({ data: { errors: bag } }).errors).toEqual(bag);
  expect(
    reasonsIn({ message: "No.", data: "Not enough channels." }).errors,
  ).toEqual({ data: "Not enough channels." });
  expect(
    reasonsIn({
      message: "No.",
      data: { password: "secret", email: "a@b.com" },
    }),
  ).toEqual({
    message: "No.",
    errors: {},
  });
  expect(reasonsIn(undefined).errors).toEqual({});
});

test("a client-create refusal names the fields and reasons but never an email or number", () => {
  const line = refusalOf(
    {
      channel_count: ["The channel count may not be greater than 0."],
      email: ["someone@example.com is already taken"],
      phone: "Phone 9876543210 is invalid",
    },
    0,
  );
  expect(line).toContain(
    "channel_count: The channel count may not be greater than 0.",
  );
  expect(line).toContain("email: <email> is already taken");
  expect(line).toContain("phone: Phone <n> is invalid");
  expect(line).toContain("(free channels in pool: 0)");
  expect(line).not.toMatch(/example\.com|9876543210/);
});
