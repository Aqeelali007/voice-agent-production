import { hangupCall } from "@/server/telephony/inbound";
import { readCallback } from "@/server/telephony/vobiz";

/** Vobiz reports that a call ended (the Application's hangup URL). */
export async function POST(request: Request) {
  const fields = await readCallback(request);
  if (!fields) return new Response(null, { status: 413 });
  return hangupCall(fields, request.headers, new URL(request.url).searchParams);
}
