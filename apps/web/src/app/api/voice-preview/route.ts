import { AgentSpec, Language } from "@voice/agent-config";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fromOtherSite } from "@/server/same-origin";
import { requireOrg } from "@/server/tenancy";
import { overLimit } from "@/server/rate-limit";
import { previewVoice } from "@/server/voice/preview";

const PreviewRequest = z.strictObject({
  voice: AgentSpec.shape.voice,
  language: Language,
});

const fail = (status: number, message: string) =>
  NextResponse.json({ error: { message } }, { status });

/** A short WAV sample of a voice with its settings, for the signed-in user's voice page. */
export async function POST(request: NextRequest) {
  if (fromOtherSite(request))
    return fail(403, "Previews must come from this site.");
  const scope = await requireOrg();
  const limited = await overLimit("voice.preview", scope.userId);
  if (limited) return fail(429, limited);
  const parsed = PreviewRequest.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) return fail(400, "Choose a voice to preview.");

  const result = await previewVoice(parsed.data.voice, parsed.data.language);
  if ("error" in result) return fail(result.status, result.error);
  return new NextResponse(result.audio as Uint8Array<ArrayBuffer>, {
    headers: {
      "content-type": "audio/wav",
      "cache-control": "private, max-age=3600",
    },
  });
}
