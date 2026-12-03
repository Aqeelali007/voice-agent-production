import { type NextRequest, NextResponse } from "next/server";

import { fromOtherSite } from "@/server/same-origin";
import { MAX_DOCUMENT_BYTES } from "@/server/telephony/voicelink";
import { submitKycDocument } from "@/server/telephony/voicelink-numbers";
import { overLimit } from "@/server/rate-limit";
import { requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

const fail = (status: number, error: string) =>
  NextResponse.json({ error }, { status });

/**
 * One KYC document (multipart: `type` pan|aadhaar|gst, `document`) streamed through to VoiceLink for the signed-in
 * workspace's client. It is never written to disk or the database and never logged.
 */
export async function POST(request: NextRequest) {
  if (fromOtherSite(request))
    return fail(403, "Uploads must come from this site.");
  const scope = await requireOrg();
  if (!canManage(scope))
    return fail(403, "Only the workspace's owners and admins can upload.");
  const limited = await overLimit("telephony.kyc", scope.userId);
  if (limited) return fail(429, limited);
  // The size is known before the body is read: no length, or too long, is refused unread.
  const length = Number(request.headers.get("content-length"));
  if (!Number.isFinite(length) || length <= 0)
    return fail(411, "The upload's size is missing.");
  if (length > MAX_DOCUMENT_BYTES + 512 * 1024)
    return fail(413, "The document is over 10 MB.");
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail(400, "The upload couldn't be read. Please try again.");
  }
  const result = await submitKycDocument(
    scope,
    form.get("type"),
    form.get("document"),
  );
  return result.error
    ? fail(422, result.error)
    : NextResponse.json({ ok: true });
}
