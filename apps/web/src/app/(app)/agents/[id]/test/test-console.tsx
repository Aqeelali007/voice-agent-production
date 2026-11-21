"use client";

import type { PipecatClient } from "@pipecat-ai/client-js";
import { MicIcon, PhoneOffIcon, PlayIcon, SendIcon } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";

import { startTestCallAction } from "@/app/(app)/agents/actions";
import { Activity } from "@/app/(app)/agents/[id]/test/activity";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { type CallEvent, conversation } from "@/lib/call-events";
import { NODE_TYPE_LABELS } from "@/lib/flow/ops";
import { languageName } from "@/lib/format";

// A test call with the agent's current draft, by voice or by typing, connected straight to the voice runtime
// (services/voice/voice/bot.py). The runtime sends the call's events as server messages, in order: what the
// caller said and the agent said, steps, tools, knowledge, collected details, language and the ending, plus
// each turn's latency. Everything on this page is drawn from them.
// The language selector: by default nothing is chosen and the agent's own language rules apply (its primary
// language, switching when the caller does). A language the tester picks is sent to the runtime (RTVI client
// message "set-language") and in every later start request, so a new call (a reconnect) goes on in it; the
// runtime checks it against the agent's. A language the agent switched to by itself is shown, never chosen.

type Mode = "voice" | "text";
type Status = "idle" | "starting" | "live" | "ended";
type Latency = {
  stt_final: number;
  llm_first_token: number | null;
  tts_first_byte: number | null;
  audio_out: number | null;
  trace?: {
    llm_requests: {
      provider_ttft?: number | null;
    }[];
    functions: {
      name: string;
      duration: number | null;
    }[];
  };
};

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

export function LatencySummary({ latency }: { latency: Latency }) {
  return (
    <div>
      <h3 className="text-xs font-medium text-muted-foreground">Last reply</h3>
      <p className="tabular-nums">
        {latency.audio_out !== null
          ? `${seconds(latency.audio_out)} after the caller stopped`
          : "Caller audio not started"}{" "}
        · speech-to-text {seconds(latency.stt_final)}
        {latency.llm_first_token !== null &&
          ` · reply processing ${seconds(latency.llm_first_token - latency.stt_final)}`}
        {latency.trace?.llm_requests.map((request, i) =>
          request.provider_ttft != null ? (
            <span key={`llm-${i}`}>
              {" "}
              · LLM {i + 1} provider TTFT {seconds(request.provider_ttft)}
            </span>
          ) : null,
        )}
        {latency.trace?.functions.map((fn, i) =>
          fn.duration !== null ? (
            <span key={`tool-${i}`}>
              {" "}
              · {fn.name} tool wait {seconds(fn.duration)}
            </span>
          ) : null,
        )}
        {latency.tts_first_byte !== null &&
          latency.llm_first_token !== null &&
          ` · voice ${seconds(latency.tts_first_byte - latency.llm_first_token)}`}
      </p>
    </div>
  );
}

export function TestConsole({
  agentId,
  languages,
}: {
  agentId: string;
  /** The agent's languages, its primary first. */
  languages: string[];
}) {
  const [mode, setMode] = useState<Mode>("text");
  const [chosen, setChosen] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState<{
    text: string;
    error?: boolean;
    language?: boolean; // a language_error: a generic error doesn't replace it
  }>();
  const [events, setEvents] = useState<CallEvent[]>([]);
  const [latency, setLatency] = useState<Latency>();
  const [draft, setDraft] = useState("");
  const [starting, startStarting] = useTransition();
  const client = useRef<PipecatClient | null>(null);
  const audio = useRef<HTMLAudioElement>(null);

  useEffect(() => () => void client.current?.disconnect(), []); // hang up when leaving the page

  const start = () =>
    startStarting(async () => {
      setMessage(undefined);
      const session = await startTestCallAction(agentId);
      if (!session.token || !session.runtimeUrl) {
        setMessage({
          text: session.error ?? "The call couldn't start.",
          error: true,
        });
        return;
      }
      setEvents([]);
      setLatency(undefined);
      setStatus("starting");
      // Loaded on demand: the client needs the browser, and most visits to this page don't call.
      const [{ PipecatClient }, { SmallWebRTCTransport }] = await Promise.all([
        import("@pipecat-ai/client-js"),
        import("@pipecat-ai/small-webrtc-transport"),
      ]);
      const call = new PipecatClient({
        transport: new SmallWebRTCTransport(),
        enableMic: mode === "voice",
        enableCam: false,
        callbacks: {
          onBotReady: () => {
            setStatus("live");
            setMessage({
              text:
                mode === "voice"
                  ? "Connected. Start talking."
                  : "Connected. Type what a caller would say.",
            });
          },
          onDisconnected: () => {
            client.current = null;
            setStatus("ended");
            setMessage({ text: "The call has ended." });
          },
          onTrackStarted: (track, participant) => {
            if (
              mode === "voice" &&
              track.kind === "audio" &&
              !participant?.local &&
              audio.current
            )
              audio.current.srcObject = new MediaStream([track]);
          },
          onServerMessage: (data: { event?: CallEvent; latency?: Latency }) => {
            const event = data?.event;
            if (event) setEvents((current) => [...current, event]);
            if (event?.type === "language_error")
              setMessage({
                text: `Couldn't switch to ${event.language}: ${event.error}`,
                error: true,
                language: true,
              });
            if (event?.type === "language")
              // a switch that worked clears an earlier failure
              setMessage((current) =>
                current?.language ? undefined : current,
              );
            if (data?.latency) setLatency(data.latency);
          },
          onError: (error) =>
            setMessage((current) =>
              current?.language
                ? current
                : {
                    text: `Error: ${(error.data as { message?: string } | undefined)?.message ?? "see the runtime's log"}`,
                    error: true,
                  },
            ),
        },
      });
      client.current = call;
      try {
        await call.startBotAndConnect({
          endpoint: `${session.runtimeUrl}/start`,
          requestData: {
            body: {
              session: session.token,
              mode,
              ...(chosen && { language: chosen }),
            },
          },
        });
      } catch (error) {
        const blocked =
          error instanceof Error && error.name === "NotAllowedError";
        setMessage({
          text: blocked
            ? "The microphone is blocked. Allow it for this page and start again."
            : `Couldn't reach the voice runtime at ${session.runtimeUrl}. Is it running? (cd services/voice, then uv run python -m voice.bot -t webrtc)`,
          error: true,
        });
        await call.disconnect().catch(() => {});
        client.current = null;
        setStatus("idle");
      }
    });

  const chooseLanguage = (code: string) => {
    if (!code) return setChosen(null); // the agent decides again (only before a call: see the select)
    setChosen(code);
    // During a call the runtime switches now; it answers with a language (or language_error) event.
    client.current?.sendClientMessage("set-language", { language: code });
  };

  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !client.current) return;
    setDraft(""); // the runtime reports it back as what the caller said
    void client.current.sendText(text, { run_immediately: true });
  };

  const step = events.findLast((e) => e.type === "step");
  const current = events.findLast((e) => e.type === "language" && e.code);
  const speaking =
    current?.type === "language" && current.code ? current.code : languages[0];
  const collected = Object.assign(
    {},
    ...events.flatMap((e) => (e.type === "collected" ? [e.fields] : [])),
  ) as Record<string, unknown>;
  const activity = events.filter(
    (e) => !["step", "collected", "heard", "said"].includes(e.type),
  );
  const lines = conversation(events);
  const live = status === "live" || status === "starting";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4">
        <fieldset
          className="flex items-center gap-1 rounded-lg border p-1"
          disabled={live || starting}
        >
          <legend className="sr-only">How to test</legend>
          {(["text", "voice"] as const).map((option) => (
            <label
              key={option}
              className="cursor-pointer rounded-md px-3 py-1.5 has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-default has-disabled:opacity-60"
            >
              <input
                type="radio"
                name="mode"
                value={option}
                checked={mode === option}
                onChange={() => setMode(option)}
                className="sr-only"
              />
              {option === "text" ? "Type" : "Talk"}
            </label>
          ))}
        </fieldset>
        {languages.length > 1 && (
          <label className="flex items-center gap-2">
            <span className="text-muted-foreground">Language</span>
            <NativeSelect
              value={chosen ?? ""}
              onChange={(e) => chooseLanguage(e.target.value)}
              disabled={starting || status === "starting"}
            >
              {/* A call can't go back to "not chosen": the runtime has no message for it. */}
              <NativeSelectOption value="" disabled={live && chosen !== null}>
                Agent decides · {languageName(speaking)}
              </NativeSelectOption>
              {languages.map((code) => (
                <NativeSelectOption key={code} value={code}>
                  {languageName(code)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
        )}
        {live ? (
          <Button
            variant="outline"
            onClick={() => client.current?.disconnect()}
          >
            <PhoneOffIcon aria-hidden />
            End call
          </Button>
        ) : (
          <Button onClick={start} disabled={starting}>
            {mode === "voice" ? (
              <MicIcon aria-hidden />
            ) : (
              <PlayIcon aria-hidden />
            )}
            {starting ? "Starting…" : "Start test call"}
          </Button>
        )}
        <p
          role="status"
          className={
            message?.error ? "text-destructive" : "text-muted-foreground"
          }
        >
          {message?.text}
        </p>
      </div>
      <p className="text-muted-foreground">
        {mode === "text"
          ? "Typing uses only the AI model, so it costs less than a voice test."
          : "Talking uses speech recognition, the AI model and the voice, like a real call."}
      </p>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section
          aria-labelledby="conversation"
          className="flex min-h-80 flex-col rounded-xl border bg-card"
        >
          <h2 id="conversation" className="border-b px-4 py-3 font-semibold">
            Conversation
          </h2>
          <ol aria-live="polite" className="flex flex-1 flex-col gap-3 p-4">
            {lines.length === 0 && (
              <li className="text-muted-foreground">
                {status === "idle"
                  ? "Start a test call; the agent greets you first."
                  : "…"}
              </li>
            )}
            {lines.map((line, i) => (
              <li
                key={i}
                className={
                  line.who === "agent"
                    ? "max-w-[85%] self-start rounded-lg bg-muted px-3 py-2"
                    : "max-w-[85%] self-end rounded-lg bg-primary px-3 py-2 text-primary-foreground"
                }
              >
                <span className="sr-only">
                  {line.who === "agent" ? "Agent: " : "Caller: "}
                </span>
                {line.text}
              </li>
            ))}
          </ol>
          {mode === "text" && (
            <form onSubmit={send} className="flex gap-2 border-t p-3">
              <Input
                aria-label="What the caller says"
                placeholder={
                  status === "live"
                    ? "Type as the caller…"
                    : "Start the call to type"
                }
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={status !== "live"}
              />
              <Button
                type="submit"
                disabled={status !== "live" || !draft.trim()}
              >
                <SendIcon aria-hidden />
                <span className="sr-only sm:not-sr-only">Send</span>
              </Button>
            </form>
          )}
          <audio ref={audio} autoPlay hidden />
        </section>

        <section
          aria-labelledby="happening"
          className="flex flex-col gap-4 rounded-xl border bg-card p-4"
        >
          <h2 id="happening" className="font-semibold">
            What&apos;s happening
          </h2>
          <div>
            <h3 className="text-xs font-medium text-muted-foreground">
              Current step
            </h3>
            <p>
              {step?.type === "step" ? (
                <>
                  {step.name}{" "}
                  <span className="text-muted-foreground">
                    · {NODE_TYPE_LABELS[step.kind] ?? step.kind}
                  </span>
                </>
              ) : (
                "Not started"
              )}
            </p>
          </div>
          <div>
            <h3 className="text-xs font-medium text-muted-foreground">
              The caller has given
            </h3>
            {Object.keys(collected).length ? (
              <dl className="grid grid-cols-[max-content_1fr] gap-x-3">
                {Object.entries(collected).map(([name, value]) => (
                  <div key={name} className="contents">
                    <dt className="text-muted-foreground">{name}</dt>
                    <dd className="wrap-break-word">{String(value)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>Nothing yet</p>
            )}
          </div>
          <div>
            <h3 className="text-xs font-medium text-muted-foreground">
              Tools, knowledge and changes
            </h3>
            {activity.length ? (
              <ol className="flex flex-col gap-2">
                {activity.map((e, i) => (
                  <li
                    key={i}
                    className={
                      e.type === "backchannel"
                        ? "px-2"
                        : "rounded-lg border p-2"
                    }
                  >
                    <Activity event={e} />
                  </li>
                ))}
              </ol>
            ) : (
              <p>Nothing yet</p>
            )}
          </div>
          {latency && <LatencySummary latency={latency} />}
        </section>
      </div>
    </div>
  );
}
