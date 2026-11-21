import { expect, test, vi } from "vitest";

import { design } from "@/server/builder/model";
import { EMPTY_REQUIREMENTS } from "@/server/builder/schemas";

test("tests can't reach real APIs, even with the real keys in .env", async () => {
  await expect(
    fetch("https://api.sarvam.ai/v2/chat/completions"),
  ).rejects.toThrow("Tests never call real APIs");
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  vi.stubEnv("SARVAM_API_KEY", "test-key"); // the builder takes the Sarvam path and is stopped
  await expect(design(EMPTY_REQUIREMENTS)).rejects.toThrow("Couldn't reach");
});
