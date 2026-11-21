import { existsSync } from "node:fs";
import path from "node:path";

import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";

import { db } from "@/db";
import { documentJobs, users } from "@/db/schema";
import { DATA_DIR } from "@/env";
import {
  deleteDocument,
  detectType,
  getDocument,
  listDocuments,
  MAX_DOCUMENT_BYTES,
  storeDocument,
} from "@/server/knowledge/documents";
import { startingOrganization } from "@/server/organizations";
import type { OrgScope } from "@/server/tenancy";

const bytes = (text: string) => new TextEncoder().encode(text);
const PDF = bytes("%PDF-1.4\n% a tiny test file\n");

async function newScope(): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

describe("document types", () => {
  test.each([
    ["price-list.pdf", PDF, "application/pdf"],
    [
      "scan.png",
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
      "image/png",
    ],
    ["photo.JPG", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]), "image/jpeg"],
    [
      "menu.docx",
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]),
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    [
      "prices.xlsx",
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
    ["faq.txt", bytes("ధరలు: 19 కేజీ సిలిండర్"), "text/plain"],
    ["stock.csv", bytes("size,price\n19,1850\n"), "text/csv"],
  ])("%s is accepted by its bytes", (name, data, type) => {
    expect(detectType(data, name)).toBe(type);
  });

  test.each([
    ["renamed.pdf", bytes("not really a pdf")],
    ["archive.zip", new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
    ["program.txt", new Uint8Array([0x4d, 0x5a, 0x00, 0x01])],
    ["broken.txt", new Uint8Array([0xc3, 0x28])],
  ])("%s is refused", (name, data) => {
    expect(detectType(data, name)).toBeUndefined();
  });
});

describe("storing documents", () => {
  test("a document is stored under ids only and queued for the worker", async () => {
    const scope = await newScope();
    const result = await storeDocument(scope, {
      name: "../../etc/Price list.pdf",
      bytes: PDF,
    });
    if (!result.ok) throw new Error(result.error);

    const found = await getDocument(scope, result.id);
    expect(found?.document).toMatchObject({
      fileName: "Price list.pdf",
      mediaType: "application/pdf",
      status: "queued",
    });
    expect(found?.document.storageKey).toBe(
      `documents/${scope.organizationId}/${result.id}`,
    );
    expect(existsSync(path.join(DATA_DIR, found!.document.storageKey))).toBe(
      true,
    );
    const jobs = await db
      .select()
      .from(documentJobs)
      .where(eq(documentJobs.documentId, result.id));
    expect(jobs).toMatchObject([
      { status: "queued", organizationId: scope.organizationId },
    ]);
  });

  test("the same file twice is stored once", async () => {
    const scope = await newScope();
    const first = await storeDocument(scope, { name: "a.pdf", bytes: PDF });
    const second = await storeDocument(scope, { name: "b.pdf", bytes: PDF });
    expect(second).toEqual({
      ok: true,
      id: first.ok && first.id,
      duplicate: true,
    });
    expect(await listDocuments(scope)).toHaveLength(1);
  });

  test("empty, oversized and unsupported files are refused with a reason", async () => {
    const scope = await newScope();
    expect(
      await storeDocument(scope, { name: "x.pdf", bytes: new Uint8Array() }),
    ).toEqual({ ok: false, error: "x.pdf is empty." });
    expect(
      await storeDocument(scope, {
        name: "big.pdf",
        bytes: new Uint8Array(MAX_DOCUMENT_BYTES + 1),
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/20 MB/) });
    expect(
      await storeDocument(scope, {
        name: "virus.exe",
        bytes: new Uint8Array([0x4d, 0x5a]),
      }),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/supported/) });
    expect(await listDocuments(scope)).toEqual([]);
  });

  test("another workspace can't see or delete it; deleting removes the file", async () => {
    const owner = await newScope();
    const other = await newScope();
    const result = await storeDocument(owner, {
      name: "a.pdf",
      bytes: bytes("%PDF-1.7 other"),
    });
    if (!result.ok) throw new Error(result.error);
    const file = path.join(
      DATA_DIR,
      "documents",
      owner.organizationId,
      result.id,
    );

    expect(await listDocuments(other)).toEqual([]);
    expect(await getDocument(other, result.id)).toBeUndefined();
    expect(await deleteDocument(other, result.id)).toBe(false);
    expect(existsSync(file)).toBe(true);

    expect(await deleteDocument(owner, result.id)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(await getDocument(owner, result.id)).toBeUndefined();
  });
});
