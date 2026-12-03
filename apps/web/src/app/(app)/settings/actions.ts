"use server";

import { APIError } from "better-auth/api";
import { refresh, revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";

import { auth } from "@/server/auth";
import {
  buyNumber,
  findNumbers,
  releaseManagedNumber,
  retryNumberSetup,
  startNumberSetup,
} from "@/server/telephony/numbers";
import {
  addPhoneNumber,
  connectVobiz,
  disconnectVobiz,
  removePhoneNumber,
} from "@/server/telephony/telephony";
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

export type PhoneLineState = { error?: string; saved?: boolean };

/** After a change to the workspace's numbers: every page that shows them (Phone numbers, agents' Answer calls tabs). */
const refreshNumbers = () => revalidatePath("/", "layout");

/** Connects the workspace's Vobiz account, or replaces its details; an empty token keeps the saved one. */
export async function connectVobizAction(
  _: PhoneLineState,
  form: FormData,
): Promise<PhoneLineState> {
  const result = await connectVobiz(await requireOrg(), {
    authId: String(form.get("authId") ?? ""),
    authToken: String(form.get("authToken") ?? ""),
  });
  if (result.error) return result;
  refreshNumbers();
  return { saved: true };
}

export async function disconnectVobizAction() {
  const result = await disconnectVobiz(await requireOrg());
  if (!result.error) refreshNumbers();
  return result;
}

export async function addPhoneNumberAction(
  _: PhoneLineState,
  form: FormData,
): Promise<PhoneLineState> {
  const result = await addPhoneNumber(await requireOrg(), form.get("number"));
  if (result.error) return result;
  refreshNumbers();
  return { saved: true };
}

export async function removePhoneNumberAction(numberId: string) {
  const id = z.uuid().safeParse(numberId);
  if (!id.success) return { error: "This number isn't in this workspace." };
  const result = await removePhoneNumber(await requireOrg(), id.data);
  if (!result.error) refreshNumbers();
  return result;
}

/** "Get a number" / "Continue verification": on to Vobiz's KYC page, or the reason it can't start. */
export async function startNumberSetupAction(): Promise<{ error?: string }> {
  const result = await startNumberSetup(await requireOrg());
  if (result.redirect) redirect(result.redirect);
  refreshNumbers(); // the workspace's Vobiz account may have been opened before the failure
  return { error: result.error };
}

export type NumberSearch = Awaited<ReturnType<typeof findNumbers>>;

/** One page of the numbers in stock; an empty `search` browses them all. */
export async function findNumbersAction(
  search: string,
  page: number,
): Promise<NumberSearch> {
  return findNumbers(await requireOrg(), search, page);
}

/**
 * Rents one number; the price is the server's, never taken from the page. `shownPaise`, the monthly price the
 * person saw, only caps it: a higher price is refused, so a rise is never charged unseen.
 */
export async function buyNumberAction(e164: string, shownPaise: number) {
  const result = await buyNumber(await requireOrg(), e164, shownPaise);
  refreshNumbers(); // also after a failure: a number may have been assigned and need its setup retried
  return result;
}

const managedNumberAction =
  (act: typeof retryNumberSetup) => async (numberId: string) => {
    const id = z.uuid().safeParse(numberId);
    if (!id.success) return { error: "This number isn't in this workspace." };
    const result = await act(await requireOrg(), id.data);
    refreshNumbers();
    return result;
  };

export async function retryNumberSetupAction(numberId: string) {
  return managedNumberAction(retryNumberSetup)(numberId);
}

export async function releaseManagedNumberAction(numberId: string) {
  return managedNumberAction(releaseManagedNumber)(numberId);
}
