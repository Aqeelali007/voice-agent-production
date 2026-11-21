import { and, asc, eq, ne } from "drizzle-orm";

import { documents, knowledgeFacts } from "@/db/schema";
import { audit } from "@/server/agents/agents";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Business facts across the workspace's documents. Two facts about the same thing that say
// different things are a conflict: neither is used until the user confirms one (the brief: "do not
// silently choose one"). Rejected facts are kept for the record but never used.

export type FactRow = {
  id: string;
  kind: string;
  subject: string;
  value: string;
  quote: string;
  page: number | null;
  status: "found" | "confirmed" | "rejected";
  documentId: string;
  documentName: string;
};

// shortcut: facts match on the exact subject (ignoring case, spacing and punctuation); "19kg cylinder"
// and "19 kg commercial cylinder" are different subjects. Use the model to group them if that bites.
const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const topic = (f: Pick<FactRow, "kind" | "subject">) =>
  `${f.kind}:${normal(f.subject)}`;

/** Facts that disagree with another fact about the same thing (and aren't settled by a confirmation). */
export function findConflicts(facts: FactRow[]): FactRow[][] {
  const groups = new Map<string, FactRow[]>();
  for (const f of facts)
    if (f.status !== "rejected")
      groups.set(topic(f), [...(groups.get(topic(f)) ?? []), f]);
  return [...groups.values()].filter((group) => {
    const values = new Set(group.map((f) => normal(f.value)));
    return values.size > 1 && !group.some((f) => f.status === "confirmed");
  });
}

/** Every fact in the workspace with its document, and the conflicts among them. */
export function listFacts(scope: OrgScope) {
  return withOrg(scope.organizationId, async (tx) => {
    const facts: FactRow[] = await tx
      .select({
        id: knowledgeFacts.id,
        kind: knowledgeFacts.kind,
        subject: knowledgeFacts.subject,
        value: knowledgeFacts.value,
        quote: knowledgeFacts.quote,
        page: knowledgeFacts.page,
        status: knowledgeFacts.status,
        documentId: documents.id,
        documentName: documents.fileName,
      })
      .from(knowledgeFacts)
      .innerJoin(documents, eq(documents.id, knowledgeFacts.documentId))
      .orderBy(asc(knowledgeFacts.kind), asc(knowledgeFacts.subject));
    return { facts, conflicts: findConflicts(facts) };
  });
}

/** The facts an agent may use: not rejected, and not part of an unresolved conflict. */
export async function usableFacts(scope: OrgScope) {
  const { facts, conflicts } = await listFacts(scope);
  const disputed = new Set(conflicts.flat().map((f) => f.id));
  return facts.filter((f) => f.status !== "rejected" && !disputed.has(f.id));
}

/**
 * Confirms a fact. Facts about the same thing that say something else are rejected, so confirming
 * one side of a conflict resolves it.
 */
export function confirmFact(scope: OrgScope, id: string) {
  return withOrg(scope.organizationId, async (tx) => {
    const [fact] = await tx
      .select()
      .from(knowledgeFacts)
      .where(eq(knowledgeFacts.id, id));
    if (!fact) return false;
    const others = await tx
      .select()
      .from(knowledgeFacts)
      .where(
        and(eq(knowledgeFacts.kind, fact.kind), ne(knowledgeFacts.id, id)),
      );
    const contradicting = others.filter(
      (o) => topic(o) === topic(fact) && normal(o.value) !== normal(fact.value),
    );
    await tx
      .update(knowledgeFacts)
      .set({ status: "confirmed" })
      .where(eq(knowledgeFacts.id, id));
    for (const o of contradicting)
      await tx
        .update(knowledgeFacts)
        .set({ status: "rejected" })
        .where(eq(knowledgeFacts.id, o.id));
    await audit(
      tx,
      scope,
      "fact.confirmed",
      fact.documentId,
      { subject: fact.subject, value: fact.value },
      "document",
    );
    return true;
  });
}

export function rejectFact(scope: OrgScope, id: string) {
  return withOrg(scope.organizationId, async (tx) => {
    const [fact] = await tx
      .update(knowledgeFacts)
      .set({ status: "rejected" })
      .where(eq(knowledgeFacts.id, id))
      .returning();
    if (fact)
      await audit(
        tx,
        scope,
        "fact.rejected",
        fact.documentId,
        { subject: fact.subject, value: fact.value },
        "document",
      );
    return Boolean(fact);
  });
}
