import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentConfig } from "./index";

const dir = import.meta.dirname;
const fixtures = (kind: "valid" | "invalid") =>
  readdirSync(join(dir, "fixtures", kind)).map((file) => [
    file,
    JSON.parse(readFileSync(join(dir, "fixtures", kind, file), "utf8")),
  ]);

describe("agent config", () => {
  it.each(fixtures("valid"))("accepts %s", (_, config) => {
    expect(AgentConfig.safeParse(config).error).toBeUndefined();
  });

  it.each(fixtures("invalid"))("rejects %s", (_, config) => {
    expect(AgentConfig.safeParse(config).success).toBe(false);
  });

  it("agent-config.schema.json matches the zod model", () => {
    const generated = `${JSON.stringify(z.toJSONSchema(AgentConfig), null, 2)}\n`;
    const path = join(dir, "agent-config.schema.json");
    if (process.env.UPDATE_SCHEMA) writeFileSync(path, generated);
    // After changing index.ts on purpose, run: UPDATE_SCHEMA=1 npm test
    expect(readFileSync(path, "utf8")).toBe(generated);
  });
});
