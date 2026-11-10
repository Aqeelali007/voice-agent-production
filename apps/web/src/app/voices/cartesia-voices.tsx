import { addAccountVoice, removeSavedVoice } from "@/app/voices/actions";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { env } from "@/env";
import { listOwnCartesiaVoices } from "@/server/voice-library/cartesia";
import { listSavedVoices } from "@/server/voice-library/library";

/** The Cartesia voices in the library; agents can use these. */
export async function SavedVoices() {
  const saved = await listSavedVoices();
  if (saved.length === 0) {
    return (
      <p className="text-muted-foreground">
        No Cartesia voices in the library yet. Add one by its ID, or from your
        account below.
      </p>
    );
  }
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {saved.map((voice) => (
        <li key={voice.voiceId} className="flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{voice.name}</p>
            <p className="truncate font-mono text-xs text-muted-foreground">
              {voice.voiceId}
            </p>
          </div>
          <form action={removeSavedVoice.bind(null, voice.voiceId)}>
            <Button
              type="submit"
              variant="ghost"
              size="sm"
              aria-label={`Remove ${voice.name}`}
            >
              Remove
            </Button>
          </form>
        </li>
      ))}
    </ul>
  );
}

/** Voices your Cartesia organization owns (your clones), read live from Cartesia. */
export async function AccountVoices() {
  const apiKey = env("CARTESIA_API_KEY");
  if (!apiKey) {
    return (
      <p className="text-muted-foreground">
        Set CARTESIA_API_KEY in the repo&apos;s .env file to list your Cartesia
        account&apos;s voices here.
      </p>
    );
  }

  const result = await listOwnCartesiaVoices(apiKey).then(
    (voices) => ({ voices }),
    (error: unknown) => ({
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  if ("error" in result) {
    return (
      <p role="alert" className="text-destructive">
        Couldn&apos;t list your Cartesia voices: {result.error}. Check
        CARTESIA_API_KEY, then reload.
      </p>
    );
  }
  if (result.voices.length === 0) {
    return (
      <p className="text-muted-foreground">
        Your Cartesia account has no voices of its own yet. Clone one in
        Cartesia, then reload this page.
      </p>
    );
  }

  const saved = new Set((await listSavedVoices()).map((v) => v.voiceId));
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {result.voices.map((voice) => (
        <li key={voice.id} className="flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{voice.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {voice.language} · <span className="font-mono">{voice.id}</span>
            </p>
          </div>
          {saved.has(voice.id) ? (
            <span className="text-muted-foreground">In the library</span>
          ) : (
            <form action={addAccountVoice.bind(null, voice.id, voice.name)}>
              <Button
                type="submit"
                variant="outline"
                size="sm"
                aria-label={`Add ${voice.name}`}
              >
                Add
              </Button>
            </form>
          )}
        </li>
      ))}
    </ul>
  );
}

export function VoiceListSkeleton({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="divide-y rounded-xl border bg-card"
    >
      {[0, 1].map((row) => (
        <div key={row} className="grid gap-2 px-4 py-3">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-56 max-w-full" />
        </div>
      ))}
    </div>
  );
}
