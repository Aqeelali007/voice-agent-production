import { transferResult } from "@/server/telephony/transfer";
import { readCallback } from "@/server/telephony/vobiz";

/** The transfer's Dial reports on the person's leg (callbackUrl) and its result (action). */
export async function POST(request: Request) {
  const fields = await readCallback(request);
  if (!fields) return new Response(null, { status: 413 });
  return transferResult(
    fields,
    request.headers,
    new URL(request.url).searchParams,
  );
}
