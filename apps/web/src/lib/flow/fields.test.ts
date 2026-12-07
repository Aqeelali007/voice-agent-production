import { AgentSpec } from "@voice/agent-config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

import {
  addField,
  removeField,
  toKey,
  uniqueKey,
  updateField,
} from "@/lib/flow/fields";

const spec = AgentSpec.parse(
  JSON.parse(
    readFileSync(
      path.resolve(
        process.cwd(),
        "../../packages/agent-config/fixtures/spec/valid/minimal-receptionist-hindi.json",
      ),
      "utf8",
    ),
  ),
);
const step = spec.workflow.nodes[0]!.id;
const names = (w: typeof spec.workflow) =>
  w.nodes.find((n) => n.id === step)!.fields?.map((f) => f.name);

describe("step fields", () => {
  test("names are made valid", () => {
    expect(toKey("Full Name!")).toBe("full_name");
    expect(toKey("123 phone")).toBe("phone");
    expect(toKey("???")).toBe("");
    expect(uniqueKey("???", [])).toBe("detail");
    expect(uniqueKey("a", ["a", "a_2"])).toBe("a_3");
  });

  test("add, rename, edit and remove keep names valid and unique", () => {
    let w = addField(spec.workflow, step);
    w = addField(w, step);
    expect(names(w)).toEqual(["detail", "detail_2"]);
    w = updateField(w, step, 1, { name: "Detail" });
    expect(names(w)).toEqual(["detail", "detail_2"]);
    w = updateField(w, step, 0, {
      name: "Your Name",
      description: "Caller's name",
      type: "phone",
      required: true,
    });
    expect(w.nodes.find((n) => n.id === step)!.fields![0]).toEqual({
      name: "your_name",
      description: "Caller's name",
      type: "phone",
      required: true,
    });
    w = updateField(w, step, 1, { description: "x" });
    expect(AgentSpec.safeParse({ ...spec, workflow: w }).success).toBe(true);
    w = removeField(removeField(w, step, 0), step, 0);
    expect(w.nodes.find((n) => n.id === step)).not.toHaveProperty("fields");
  });
});
