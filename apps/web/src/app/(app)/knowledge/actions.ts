"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import type { ConfirmState } from "@/components/confirm-button";
import { deleteDocument } from "@/server/knowledge/documents";
import { confirmFact, rejectFact } from "@/server/knowledge/facts";
import { requireOrg } from "@/server/tenancy";

const Id = z.uuid();

export async function deleteDocumentAction(
  documentId: unknown,
): Promise<ConfirmState> {
  const scope = await requireOrg();
  const id = Id.safeParse(documentId);
  if (!id.success || !(await deleteDocument(scope, id.data)))
    return { error: "This document doesn't exist." };
  redirect("/knowledge");
}

/** Confirms a fact; facts about the same thing that say otherwise are rejected. */
export async function confirmFactAction(factId: unknown) {
  const scope = await requireOrg();
  const id = Id.safeParse(factId);
  if (id.success) await confirmFact(scope, id.data);
  refresh();
}

export async function rejectFactAction(factId: unknown) {
  const scope = await requireOrg();
  const id = Id.safeParse(factId);
  if (id.success) await rejectFact(scope, id.data);
  refresh();
}
