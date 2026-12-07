import type { Field, NodeType } from "@voice/agent-config";

import { updateNode, type Workflow } from "@/lib/flow/ops";

// Editing the details a step collects (its `fields`). Pure functions over the workflow, like ops.ts.

/** The steps that ask the caller for details. */
export const FIELD_STEPS = new Set<NodeType>([
  "customer_identification",
  "information_collection",
]);

export const FIELD_TYPES: Record<Field["type"], string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  time: "Time",
  phone: "Phone number",
  email: "Email",
};

/** What the owner typed as a valid name: lowercase letters, digits and _, starting with a letter, up to 64. */
export function toKey(raw: string) {
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+|_+$/g, "");
  return key.slice(0, 64).replace(/_+$/, "");
}

/** `base` (or "detail" if nothing usable), then base_2, base_3… among `taken`. */
export function uniqueKey(base: string, taken: Iterable<string>) {
  const used = new Set(taken);
  const root = toKey(base).slice(0, 60) || "detail";
  if (!used.has(root)) return root;
  for (let i = 2; ; i++) if (!used.has(`${root}_${i}`)) return `${root}_${i}`;
}

const fieldsOf = (workflow: Workflow, id: string) =>
  workflow.nodes.find((n) => n.id === id)?.fields ?? [];

const setFields = (workflow: Workflow, id: string, fields: Field[]) =>
  updateNode(workflow, id, { fields: fields.length ? fields : undefined });

export function addField(workflow: Workflow, id: string): Workflow {
  const fields = fieldsOf(workflow, id);
  const name = uniqueKey(
    "detail",
    fields.map((f) => f.name),
  );
  return setFields(workflow, id, [
    ...fields,
    { name, description: "", type: "text", required: false },
  ]);
}

/** A renamed field is made valid and unique within its step. */
export function updateField(
  workflow: Workflow,
  id: string,
  index: number,
  patch: Partial<Field>,
): Workflow {
  const fields = fieldsOf(workflow, id);
  if (!fields[index]) return workflow;
  const next = { ...fields[index], ...patch };
  if (patch.name !== undefined)
    next.name = uniqueKey(
      patch.name,
      fields.filter((_, i) => i !== index).map((f) => f.name),
    );
  return setFields(
    workflow,
    id,
    fields.map((f, i) => (i === index ? next : f)),
  );
}

export function removeField(
  workflow: Workflow,
  id: string,
  index: number,
): Workflow {
  return setFields(
    workflow,
    id,
    fieldsOf(workflow, id).filter((_, i) => i !== index),
  );
}
