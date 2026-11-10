import type { VoiceRef } from "@voice/agent-config";
import { and, asc, eq } from "drizzle-orm";
import { connection } from "next/server";

import { db } from "@/db";
import { voices } from "@/db/schema/voices";
import type { LibraryVoice } from "@/lib/voices";

import { SARVAM_VOICE_IDS, SARVAM_VOICES } from "./sarvam";

export type SavedVoice = typeof voices.$inferSelect;

/** Cartesia voices added to the library, oldest first. */
export async function listSavedVoices(): Promise<SavedVoice[]> {
  await connection(); // synchronous driver: see src/server/agents.ts
  return db.select().from(voices).orderBy(asc(voices.createdAt)).all();
}

/** Every voice an agent can use: the saved Cartesia voices, then Sarvam's stock voices. */
export async function listLibraryVoices(): Promise<LibraryVoice[]> {
  const saved = (await listSavedVoices()).map((voice): LibraryVoice => ({
    provider: voice.provider,
    voiceId: voice.voiceId,
    label: voice.name,
    group: "Cartesia · your voices",
    languageTag: null,
  }));
  return [...saved, ...SARVAM_VOICES];
}

/** Whether an agent may use this voice: a Sarvam stock voice, or a Cartesia voice in the library. */
export function isKnownVoice(voice: VoiceRef): boolean {
  if (voice.provider === "sarvam") return SARVAM_VOICE_IDS.has(voice.voice_id);
  const saved = db
    .select()
    .from(voices)
    .where(
      and(
        eq(voices.provider, voice.provider),
        eq(voices.voiceId, voice.voice_id),
      ),
    )
    .get();
  return saved !== undefined;
}

/** Adds a Cartesia voice, or renames it if it's already in the library. */
export function saveVoice(voice: { voiceId: string; name: string }) {
  db.insert(voices)
    .values({ provider: "cartesia", ...voice })
    .onConflictDoUpdate({
      target: [voices.provider, voices.voiceId],
      set: { name: voice.name },
    })
    .run();
}

export function removeVoice(voiceId: string) {
  db.delete(voices)
    .where(and(eq(voices.provider, "cartesia"), eq(voices.voiceId, voiceId)))
    .run();
}
