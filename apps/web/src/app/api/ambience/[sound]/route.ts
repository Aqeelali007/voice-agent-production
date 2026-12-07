import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import type { AmbienceSound } from "@voice/agent-config";
import { type NextRequest, NextResponse } from "next/server";

import { requireOrg } from "@/server/tenancy";

// Only these ids are served, each as a fixed file: nothing from the request becomes part of a path.
const FILES: Record<AmbienceSound, string> = {
  call_center: "call center.mp3",
  general_store: "general stores.mp3",
  hotel: "hotel ambience.mp3",
  office: "office ambience.mp3",
  quiet: "quiet ambience.mp3",
};
const DIR = path.resolve(
  process.cwd(),
  "..",
  "..",
  "resources",
  "background ambience",
);

/** A background sound for the voice page's preview, for signed-in users. */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ sound: string }> },
) {
  await requireOrg();
  const { sound } = await params;
  if (!Object.hasOwn(FILES, sound))
    return NextResponse.json(
      { error: { message: "No such sound." } },
      { status: 404 },
    );
  const file = path.join(DIR, FILES[sound as AmbienceSound]);
  const size = await stat(file)
    .then((s) => s.size)
    .catch(() => undefined);
  if (size === undefined)
    return NextResponse.json(
      { error: { message: "No such sound." } },
      { status: 404 },
    );
  return new NextResponse(
    Readable.toWeb(createReadStream(file)) as ReadableStream,
    {
      headers: {
        "content-type": "audio/mpeg",
        "content-length": String(size),
        "cache-control": "private, max-age=86400",
        "x-content-type-options": "nosniff",
      },
    },
  );
}
