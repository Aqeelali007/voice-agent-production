import { answerCall } from "@/server/telephony/inbound";
import { readCallback } from "@/server/telephony/vobiz";

/** Vobiz asks how to answer a call to one of a workspace's numbers (the Application's answer URL). */
export async function POST(request: Request) {
  const fields = await readCallback(request);
  if (!fields) return new Response(null, { status: 413 });
  return answerCall(fields, request.headers, new URL(request.url).searchParams);
}
