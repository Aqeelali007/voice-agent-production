"use server";

import { APIError } from "better-auth/api";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/server/auth";
import { requireOrg } from "@/server/tenancy";
import { setCallRetention } from "@/server/workspace";

export async function signOut() {
  await auth.api.signOut({ headers: await headers() });
  redirect("/");
}

export type DeleteAccountState = { error?: string };

/**
 * Deletes the signed-in account, and with it every workspace it's the only member of
 * (see deleteSoleOrganizations). Better Auth requires a recent sign-in for this.
 */
export async function deleteAccount(): Promise<DeleteAccountState> {
  try {
    await auth.api.deleteUser({ body: {}, headers: await headers() });
  } catch (error) {
    if (error instanceof APIError && error.status === "BAD_REQUEST")
      return {
        error:
          "For your safety, sign out and sign in again, then delete your account.",
      };
    console.error("delete account failed", error);
    return { error: "Your account couldn't be deleted. Please try again." };
  }
  redirect("/");
}

/** How long the workspace keeps call records: a number of days, or "" to keep them. */
export async function saveRetentionAction(
  _: { error?: string; saved?: boolean },
  form: FormData,
): Promise<{ error?: string; saved?: boolean }> {
  const value = form.get("days");
  const result = await setCallRetention(
    await requireOrg(),
    value === "" ? null : Number(value),
  );
  if (result.error) return result;
  refresh();
  return { saved: true };
}
