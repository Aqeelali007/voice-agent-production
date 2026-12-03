"use server";

import { refresh, revalidatePath } from "next/cache";
import { z } from "zod";

import { placeCall } from "@/server/telephony/outbound";
import { assignPhoneNumber } from "@/server/telephony/telephony";
import { requireOrg } from "@/server/tenancy";

/** Puts the agent on one of the workspace's numbers; "" takes it off its number. */
export async function assignPhoneNumberAction(
  agentId: string,
  numberId: string,
): Promise<{ error?: string; saved?: boolean }> {
  const agent = z.uuid().safeParse(agentId);
  const number = z.union([z.uuid(), z.literal("")]).safeParse(numberId);
  if (!agent.success) return { error: "This agent doesn't exist." };
  if (!number.success) return { error: "This number isn't in this workspace." };
  const result = await assignPhoneNumber(
    await requireOrg(),
    agent.data,
    number.data || null,
  );
  if (result.error) return result;
  revalidatePath("/", "layout"); // Phone numbers and the other agents' Answer calls tabs show who's on each number
  return { saved: true };
}

/** Has the agent call a number (with the caller's confirmation of consent); the call shows in its log. */
export async function placeCallAction(
  agentId: string,
  input: unknown,
): Promise<{ error?: string; placed?: boolean }> {
  const agent = z.uuid().safeParse(agentId);
  if (!agent.success) return { error: "This agent doesn't exist." };
  const result = await placeCall(await requireOrg(), agent.data, input);
  refresh(); // a failed call is in the log too
  return result.error ? { error: result.error } : { placed: true };
}
