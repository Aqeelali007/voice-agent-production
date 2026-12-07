import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    setupFiles: ["./src/test/setup.ts"], // in-memory Postgres per test file, never the real database
    env: { DATA_DIR: path.join(tmpdir(), "voice-agents-test-data") }, // uploaded files, never ./data
    testTimeout: 30_000, // the full suite runs files in parallel on one machine: 5s timed out healthy tests under load
  },
});
