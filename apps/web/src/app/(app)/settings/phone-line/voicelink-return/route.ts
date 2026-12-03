import { redirect } from "next/navigation";

import { checkVoicelinkKyc } from "@/server/telephony/voicelink-numbers";
import { requireOrg } from "@/server/tenancy";

/**
 * Where VoiceLink's callback page sends the browser back after DigiLocker (Aadhaar). Its query is ignored: the client's
 * KYC is read from VoiceLink with our reseller account instead (rate-limited per person), then the person goes back
 * to Phone numbers.
 */
export async function GET() {
  const scope = await requireOrg();
  await checkVoicelinkKyc(scope);
  redirect("/numbers");
}
