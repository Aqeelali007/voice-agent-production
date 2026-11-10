import { defineConfig } from "drizzle-kit";

import { DATABASE_FILE } from "./src/db/file";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema",
  out: "./drizzle",
  dbCredentials: { url: DATABASE_FILE },
});
