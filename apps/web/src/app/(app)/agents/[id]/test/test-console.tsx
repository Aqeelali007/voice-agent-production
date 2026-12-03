"use client";

import type { PipecatClient } from "@pipecat-ai/client-js";
import { useEffect, useRef, useState, useTransition } from "react";

import { startTestCallAction } from "@/app/(app)/agents/actions";
import {
  type Latency,
  TestConsolePresentation,
} from "@/app/(app)/agents/[id]/test/test-console-presentation";
import { type CallSessionStatus } from "@/components/call-session-state";
import { type CallEvent, conversation } from "@/lib/call-events";

// A test call with the agent's current draft, by voice or by typing, connected straight to the voice runtime
// (services/voice/voice/bot.py). The runtime sends the call's events as server messages, in order: what the
// caller said and the agent said, steps, tools, knowledge, collected details, language and the ending, plus
// each turn's latency. Everything on this page is drawn from them.
// The language selector: by default nothing is chosen and the agent's own language rules apply (its primary
// language, switching when the caller does). A language the tester picks is sent to the runtime (RTVI client
// message "set-language") and in every later start request, so a new call (a reconnect) goes on in it; the
// runtime checks it against the agent's. A language the agent switched to by itself is shown, never chosen.

type Mode = "voice" | "text";
type StartupStage = "session" | "client" | "connect";

export function startupFailureMessage(
  stage: StartupStage,
  error: unknown,
  runtimeUrl?: string,
) {
  if (stage === "session")
    return "The test call couldn't be created. Try again.";
  if (stage === "client")
    return "The voice test client couldn't load. Check the browser connection, then try again.";
  if (error instanceof Error && error.name === "NotAllowedError")
    return "The microphone is blocked. Allow it for this page and start again.";
  return `Couldn't reach the voice runtime${runtimeUrl ? ` at ${runtimeUrl}` : ""}. Is it running? (cd services/voice, then uv run python -m voice.bot -t webrtc)`;
}

export { LatencySummary } from "@/app/(app)/agents/[id]/test/test-console-presentation";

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
  const [status, setStatus] = useState<CallSessionStatus>("idle");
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
      let stage: StartupStage = "session";
      let call: PipecatClient | null = null;
      let runtimeUrl: string | undefined;
      try {
        const session = await startTestCallAction(agentId);
        runtimeUrl = session.runtimeUrl ?? undefined;
        if (!session.token || !session.runtimeUrl) {
          setMessage({
            text: session.error ?? "The call couldn't start.",
            error: true,
          });
          setStatus("idle");
          return;
        }
        setEvents([]);
        setLatency(undefined);
        setStatus("starting");
        stage = "client";
        // Loaded on demand: the client needs the browser, and most visits to this page don't call.
        const [{ PipecatClient }, { SmallWebRTCTransport }] = await Promise.all(
          [
            import("@pipecat-ai/client-js"),
            import("@pipecat-ai/small-webrtc-transport"),
          ],
        );
        call = new PipecatClient({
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
            onServerMessage: (data: {
              event?: CallEvent;
              latency?: Latency;
            }) => {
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
        stage = "connect";
        await call.startBotAndConnect({
          endpoint: `${runtimeUrl}/start`,
          requestData: {
            body: {
              session: session.token,
              mode,
              ...(chosen && { language: chosen }),
            },
          },
        });
      } catch (error) {
        console.error("Test call startup failed", {
          stage,
          name: error instanceof Error ? error.name : typeof error,
        });
        setMessage({
          text: startupFailureMessage(stage, error, runtimeUrl),
          error: true,
        });
        await call?.disconnect().catch(() => {});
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

  return (
    <TestConsolePresentation
      mode={mode}
      chosen={chosen}
      status={status}
      languages={languages}
      speaking={speaking}
      message={message}
      step={step?.type === "step" ? step : undefined}
      collected={collected}
      activity={activity}
      lines={lines}
      latency={latency}
      draft={draft}
      starting={starting}
      audioRef={audio}
      onStart={start}
      onEnd={() => client.current?.disconnect()}
      onModeChange={setMode}
      onChooseLanguage={chooseLanguage}
      onDraftChange={setDraft}
      onSend={send}
    />
  );
}
