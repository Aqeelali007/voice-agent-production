import { redirect } from "next/navigation";

import { overLimit } from "@/server/rate-limit";
import { confirmKyc } from "@/server/telephony/numbers";
import { requireOrg } from "@/server/tenancy";

/**
 * Where Vobiz's KYC page sends the browser back. Its query (session, status, auth id) is ignored: the KYC status of
 * the workspace's own sub-account is read from Vobiz with our parent account instead (rate-limited per person), then
 * the person goes back to Phone numbers. The address stays here because Vobiz sessions already started were given it (KYC_RETURN_PATH).
 */
export async function GET() {
  const scope = await requireOrg();
  if (!(await overLimit("telephony.kyc", scope.userId)))
    await confirmKyc(scope.organizationId);
  redirect("/numbers");
}
