import { type NextRequest, NextResponse } from "next/server";

import {
  MAX_DOCUMENT_BYTES,
  storeDocument,
} from "@/server/knowledge/documents";
import { fromOtherSite } from "@/server/same-origin";
import { overLimit } from "@/server/rate-limit";
import { requireOrg } from "@/server/tenancy";

const fail = (status: number, code: string, message: string) =>
  NextResponse.json({ error: { code, message } }, { status });

/** Uploads one business document (multipart field "file") into the signed-in workspace. */
export async function POST(request: NextRequest) {
  if (fromOtherSite(request))
    return fail(403, "forbidden", "Uploads must come from this site.");

  const scope = await requireOrg();
  const limited = await overLimit("document.upload", scope.userId);
  if (limited) return fail(429, "rate_limited", limited);
  // Bodies past proxyClientMaxBodySize (next.config.ts) would arrive cut short, so refuse them first.
  if (
    Number(request.headers.get("content-length") ?? 0) >
    MAX_DOCUMENT_BYTES + 512 * 1024
  )
    return fail(413, "too_large", "Files can be up to 20 MB.");

  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    return fail(
      400,
      "bad_upload",
      "The upload couldn't be read. Please try again.",
    );
  }
  if (!(file instanceof File))
    return fail(400, "bad_upload", "Choose a file to upload.");

  const result = await storeDocument(scope, {
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
  if (!result.ok) return fail(400, "unsupported", result.error);
  return NextResponse.json(result, { status: result.duplicate ? 200 : 201 });
}
