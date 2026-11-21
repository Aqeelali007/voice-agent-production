import { describe, expect, test } from "vitest";

import { db } from "@/db";
import { documents, knowledgeFacts, users } from "@/db/schema";
import { listDocuments } from "@/server/knowledge/documents";
import {
  confirmFact,
  listFacts,
  rejectFact,
  usableFacts,
} from "@/server/knowledge/facts";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, withOrg } from "@/server/tenancy";

async function newScope(): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

/** A ready document with the given facts, as the knowledge worker leaves it. */
async function documentWith(
  scope: OrgScope,
  name: string,
  facts: [string, string, string][],
) {
  return withOrg(scope.organizationId, async (tx) => {
    const [doc] = await tx
      .insert(documents)
      .values({
        organizationId: scope.organizationId,
        fileName: name,
        mediaType: "text/plain",
        sizeBytes: 10,
        sha256: crypto.randomUUID(),
        storageKey: `documents/${crypto.randomUUID()}`,
        status: "ready",
      })
      .returning({ id: documents.id });
    const rows = await tx
      .insert(knowledgeFacts)
      .values(
        facts.map(([kind, subject, value]) => ({
          organizationId: scope.organizationId,
          documentId: doc!.id,
          kind,
          subject,
          value,
          quote: `${subject}: ${value}`,
        })),
      )
      .returning({ id: knowledgeFacts.id, value: knowledgeFacts.value });
    return rows;
  });
}

describe("business facts", () => {
  test("two documents giving different prices for the same thing are a conflict, and neither is used", async () => {
    const scope = await newScope();
    await documentWith(scope, "price-list.pdf", [
      ["price", "19 kg Cylinder", "Rs 1850"],
      ["hours", "Sunday", "Closed"],
    ]);
    await documentWith(scope, "old-rates.pdf", [
      ["price", "19 kg  cylinder.", "Rs 1900"],
    ]);

    const { conflicts } = await listFacts(scope);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.map((f) => [f.value, f.documentName]).sort()).toEqual([
      ["Rs 1850", "price-list.pdf"],
      ["Rs 1900", "old-rates.pdf"],
    ]);
    expect((await usableFacts(scope)).map((f) => f.subject)).toEqual([
      "Sunday",
    ]);
  });

  test("the same fact in two documents is not a conflict", async () => {
    const scope = await newScope();
    await documentWith(scope, "a.pdf", [["price", "5 kg cylinder", "Rs 650"]]);
    await documentWith(scope, "b.pdf", [["price", "5 KG cylinder", "rs 650"]]);
    expect((await listFacts(scope)).conflicts).toEqual([]);
    expect(await usableFacts(scope)).toHaveLength(2);
  });

  test("confirming one side resolves the conflict and rejects the other", async () => {
    const scope = await newScope();
    const [current] = await documentWith(scope, "price-list.pdf", [
      ["price", "19 kg cylinder", "Rs 1850"],
    ]);
    await documentWith(scope, "old-rates.pdf", [
      ["price", "19 kg cylinder", "Rs 1900"],
    ]);

    expect(await confirmFact(scope, current!.id)).toBe(true);

    const { facts, conflicts } = await listFacts(scope);
    expect(conflicts).toEqual([]);
    expect(facts.map((f) => [f.value, f.status]).sort()).toEqual([
      ["Rs 1850", "confirmed"],
      ["Rs 1900", "rejected"],
    ]);
    expect((await usableFacts(scope)).map((f) => f.value)).toEqual(["Rs 1850"]);
  });

  test("a rejected fact is never used; another workspace can't touch the facts", async () => {
    const scope = await newScope();
    const other = await newScope();
    const [fact] = await documentWith(scope, "a.pdf", [
      ["policy", "Refunds", "Within 7 days"],
    ]);

    expect(await confirmFact(other, fact!.id)).toBe(false);
    expect(await rejectFact(other, fact!.id)).toBe(false);
    expect(await listFacts(other)).toEqual({ facts: [], conflicts: [] });

    expect((await listDocuments(scope))[0]?.facts).toBe(1);
    expect(await rejectFact(scope, fact!.id)).toBe(true);
    expect(await usableFacts(scope)).toEqual([]);
    expect((await listDocuments(scope))[0]?.facts).toBe(0); // rejected facts aren't counted
  });
});
