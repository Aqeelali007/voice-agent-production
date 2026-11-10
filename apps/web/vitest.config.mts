import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    env: { DATABASE_FILE: ":memory:" }, // each test file gets its own empty database, never app.sqlite
    setupFiles: ["./src/test/setup.ts"],
  },
});
