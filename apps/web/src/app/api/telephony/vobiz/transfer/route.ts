import { transferXml } from "@/server/telephony/transfer";

/** Vobiz asks how to continue a call we transferred (the transfer's aleg_url): a Dial to the person. */
export async function POST(request: Request) {
  await request.body?.cancel(); // its fields aren't needed: our signed query names the call
  return transferXml(request.headers, new URL(request.url).searchParams);
}
