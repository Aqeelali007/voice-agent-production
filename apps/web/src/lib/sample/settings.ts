import { toCsv } from "@/app/(app)/calls/csv";

import { SAMPLE_CALLS, type SampleCall } from "./data";

// The sample tabs of Settings: the consent log and its CSV, and checks for the do-not-call list.

export type ConsentRow = {
  callId: string;
  caller: string;
  phone: string;
  when: string;
  notice: string;
};

/** One row per call: the recording and AI notice was played at its start. */
export const consentLog = (calls: SampleCall[] = SAMPLE_CALLS): ConsentRow[] =>
  calls.map((c) => ({
    callId: c.id,
    caller: c.contact,
    phone: c.phone,
    when: `${c.daysAgo === 0 ? "Today" : `${c.daysAgo} days ago`}, ${c.time}`,
    notice: "Recording and AI notice played",
  }));

export const consentCsv = (rows: ConsentRow[]) =>
  toCsv([
    ["Call ID", "Caller", "Phone", "When", "Notice"],
    ...rows.map((r) => [r.callId, r.caller, r.phone, r.when, r.notice]),
  ]);

const digitsOf = (phone: string) => phone.replace(/\D/g, "");

/** An Indian number without its +91 or 0 prefix, so each way of writing it compares equal. */
const nationalDigits = (phone: string) => {
  const digits = digitsOf(phone);
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
};

/** Why a number can't go on the do-not-call list, or null when it can. */
export function doNotCallError(input: string, list: string[]) {
  const value = input.trim();
  if (!value) return "Enter a phone number.";
  if (/[^\d\s+()-]/.test(value))
    return "Use digits only, with spaces, + or - if you like.";
  const digits = digitsOf(value);
  if (digits.length < 8 || digits.length > 15)
    return "A phone number has 8 to 15 digits.";
  if (list.some((n) => nationalDigits(n) === nationalDigits(value)))
    return "That number is already on the list.";
  return null;
}
