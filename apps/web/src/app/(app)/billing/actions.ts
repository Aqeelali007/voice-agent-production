"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { confirmTopUp, startTopUp } from "@/server/billing/topup";
import { overLimit } from "@/server/rate-limit";
import { requireOrg } from "@/server/tenancy";

/** Creates the Razorpay order for a top-up of `rupees` of credits. */
export async function startTopUpAction(rupees: string) {
  const scope = await requireOrg();
  const limited = await overLimit("billing.order", scope.userId);
  if (limited) return { error: limited };
  return startTopUp(scope, rupees);
}

/** Checkout's success callback: credits the order once its signature holds, then shows the balance. */
export async function confirmTopUpAction(input: unknown) {
  const scope = await requireOrg();
  const result = await confirmTopUp(scope, input);
  if (result.error) return result;
  revalidatePath("/", "layout"); // the sidebar's balance too
  redirect("/billing");
}
