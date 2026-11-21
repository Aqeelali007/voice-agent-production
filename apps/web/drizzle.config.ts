import { defineConfig } from "drizzle-kit";

import { DATABASE_URL } from "./src/db/url";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema",
  out: "./drizzle",
  dbCredentials: { url: DATABASE_URL },
});
