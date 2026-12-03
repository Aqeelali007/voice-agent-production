import {
  MicIcon,
  MicOffIcon,
  PhoneOffIcon,
  PlayIcon,
  SendIcon,
} from "lucide-react";
import type { FormEventHandler, Ref } from "react";

import { Activity } from "@/app/(app)/agents/[id]/test/activity";
import {
  CallSessionState,
  type CallSessionStatus,
} from "@/components/call-session-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import type { CallEvent, Line } from "@/lib/call-events";
import { NODE_TYPE_LABELS } from "@/lib/flow/ops";
import { languageName } from "@/lib/format";

type Mode = "voice" | "text";

export type Latency = {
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

export type TestConsolePresentationProps = {
  mode: Mode;
  chosen: string | null;
  status: CallSessionStatus;
  languages: string[];
  speaking: string;
  message:
    | {
        text: string;
        error?: boolean;
        language?: boolean;
      }
    | undefined;
  step: Extract<CallEvent, { type: "step" }> | undefined;
  collected: Record<string, unknown>;
  activity: CallEvent[];
  lines: Line[];
  latency: Latency | undefined;
  draft: string;
  starting: boolean;
  audioRef: Ref<HTMLAudioElement>;
  onStart: () => void;
  onEnd: () => void;
  onModeChange: (mode: Mode) => void;
  onChooseLanguage: (code: string) => void;
  onDraftChange: (draft: string) => void;
  onSend: FormEventHandler<HTMLFormElement>;
};

export function TestConsolePresentation({
  mode,
  chosen,
  status,
  languages,
  speaking,
  message,
  step,
  collected,
  activity,
  lines,
  latency,
  draft,
  starting,
  audioRef,
  onStart,
  onEnd,
  onModeChange,
  onChooseLanguage,
  onDraftChange,
  onSend,
}: TestConsolePresentationProps) {
  const connecting = status === "starting" || starting;
  const sessionActive = status === "starting" || status === "live";
  const statusMessage =
    status === "starting"
      ? "Opening the test session."
      : status === "ended"
        ? "The test session is closed."
        : status === "live"
          ? "Connected to the agent."
          : "Ready when you are.";

  return (
    <section
      data-slot="test-console-studio"
      aria-label="Conversational test studio"
      className="flex min-w-0 flex-col gap-4"
    >
      <div className="overflow-hidden rounded-xl border bg-card">
        <div
          data-slot="test-console-session-bar"
          className="grid gap-3 p-3 sm:p-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-start"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <CallSessionState state={status} />
            <fieldset
              className="flex items-center gap-1 rounded-lg border bg-background p-1"
              disabled={sessionActive || starting}
            >
              <legend className="sr-only">How to test</legend>
              {(["text", "voice"] as const).map((option) => (
                <label
                  key={option}
                  className="min-w-16 cursor-pointer rounded-md px-3 py-1.5 text-center text-sm has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-default has-disabled:opacity-60"
                >
                  <input
                    type="radio"
                    name="mode"
                    value={option}
                    checked={mode === option}
                    onChange={() => onModeChange(option)}
                    className="sr-only"
                  />
                  {option === "text" ? "Type" : "Talk"}
                </label>
              ))}
            </fieldset>
            {languages.length > 1 && (
              <label className="flex min-w-0 items-center gap-2 text-sm">
                <span className="text-muted-foreground">Language</span>
                <NativeSelect
                  value={chosen ?? ""}
                  onChange={(event) => onChooseLanguage(event.target.value)}
                  disabled={starting || status === "starting"}
                  className="min-w-0"
                >
                  <NativeSelectOption
                    value=""
                    disabled={status === "live" && chosen !== null}
                  >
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
          </div>

          <div className="flex w-full items-center gap-2 md:w-auto">
            {status === "live" ? (
              <Button
                variant="outline"
                onClick={onEnd}
                className="flex-1 md:flex-none"
              >
                <PhoneOffIcon aria-hidden />
                End call
              </Button>
            ) : (
              <Button
                onClick={onStart}
                disabled={connecting}
                className="flex-1 md:flex-none"
              >
                {mode === "voice" ? (
                  <MicIcon aria-hidden />
                ) : (
                  <PlayIcon aria-hidden />
                )}
                {connecting
                  ? "Starting…"
                  : message?.error
                    ? "Try again"
                    : status === "ended"
                      ? "Start a new call"
                      : "Start test call"}
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-1 border-t bg-muted/20 px-3 py-2.5 sm:px-4 md:flex-row md:items-center md:justify-between">
          <p
            role="status"
            className={message?.error ? "text-sm text-destructive" : "text-sm"}
          >
            {message?.text ?? statusMessage}
          </p>
          <p className="text-xs text-muted-foreground">
            {mode === "text"
              ? "Typing uses only the AI model, so it costs less than a voice test."
              : "Talking uses speech recognition, the AI model and the voice, like a real call."}
          </p>
        </div>
      </div>

      <div
        data-slot="test-console-workspace"
        className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]"
      >
        <section
          data-slot="test-console-transcript"
          aria-labelledby="conversation"
          className="flex min-h-80 min-w-0 flex-col overflow-hidden rounded-xl border bg-card sm:min-h-104 lg:min-h-136"
        >
          <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
            <div>
              <h2 id="conversation" className="font-semibold">
                Conversation
              </h2>
              <p className="text-xs text-muted-foreground">
                What the caller and agent say during this session
              </p>
            </div>
            <span className="shrink-0 rounded-md border bg-muted/30 px-2 py-1 text-xs text-muted-foreground tabular-nums">
              {mode === "text" ? "Typed test" : "Voice test"}
              {lines.length > 0 &&
                ` · ${lines.length} message${lines.length === 1 ? "" : "s"}`}
            </span>
          </div>

          <ol
            aria-live="polite"
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-5"
          >
            {lines.length === 0 && (
              <li className="my-auto flex flex-col items-center gap-1 py-10 text-center">
                <p className="font-medium">
                  {status === "idle"
                    ? "No conversation yet"
                    : "Waiting for the first message"}
                </p>
                <p className="max-w-sm text-sm text-muted-foreground">
                  {status === "idle"
                    ? "Start a test call; the agent greets you first."
                    : "Messages appear here as the runtime reports them."}
                </p>
              </li>
            )}
            {lines.map((line, i) => (
              <li
                key={i}
                className={
                  line.who === "agent"
                    ? "flex max-w-[90%] flex-col self-start sm:max-w-[80%]"
                    : "flex max-w-[90%] flex-col items-end self-end sm:max-w-[80%]"
                }
              >
                <span className="mb-1 px-1 text-[0.6875rem] font-medium text-muted-foreground">
                  {line.who === "agent" ? "Agent" : "Caller"}
                </span>
                <p
                  className={
                    line.who === "agent"
                      ? "rounded-lg border bg-muted/50 px-3 py-2"
                      : "rounded-lg bg-primary px-3 py-2 text-primary-foreground"
                  }
                >
                  {line.text}
                </p>
              </li>
            ))}
          </ol>

          {mode === "text" ? (
            <form
              data-slot="test-console-composer"
              onSubmit={onSend}
              className="flex gap-2 border-t bg-background/60 p-3"
            >
              <Input
                aria-label="What the caller says"
                placeholder={
                  status === "live"
                    ? "Type as the caller…"
                    : "Start the call to type"
                }
                value={draft}
                onChange={(event) => onDraftChange(event.target.value)}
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
          ) : (
            <div
              data-slot="test-console-mic"
              className="flex items-center gap-2 border-t bg-muted/20 px-4 py-3 text-sm text-muted-foreground"
            >
              {status === "live" ? (
                <MicIcon aria-hidden className="size-4 shrink-0 text-success" />
              ) : (
                <MicOffIcon aria-hidden className="size-4 shrink-0" />
              )}
              <span>
                {status === "live"
                  ? "Microphone on. Speak as the caller; your audio goes straight to the voice runtime."
                  : "Microphone off. It turns on when the call connects."}
              </span>
            </div>
          )}
          <audio ref={audioRef} autoPlay hidden />
        </section>

        <aside
          data-slot="test-console-inspector"
          aria-labelledby="runtime-inspector"
          className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card"
        >
          <div className="border-b px-4 py-3">
            <h2 id="runtime-inspector" className="font-semibold">
              Runtime inspector
            </h2>
            <p className="text-xs text-muted-foreground">
              Events and timing from the current session
            </p>
          </div>
          <div className="divide-y">
            <details className="group" open>
              <summary className="cursor-pointer px-4 py-3 font-medium">
                Current step
              </summary>
              <div className="px-4 pb-4 text-sm">
                {step ? (
                  <>
                    <p>{step.name}</p>
                    <p className="text-muted-foreground">
                      {NODE_TYPE_LABELS[step.kind] ?? step.kind}
                    </p>
                  </>
                ) : (
                  <p className="text-muted-foreground">Not started</p>
                )}
              </div>
            </details>

            <details className="group" open={Object.keys(collected).length > 0}>
              <summary className="cursor-pointer px-4 py-3 font-medium">
                Caller details
              </summary>
              <div className="px-4 pb-4 text-sm">
                {Object.keys(collected).length ? (
                  <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
                    {Object.entries(collected).map(([name, value]) => (
                      <div key={name} className="contents">
                        <dt className="text-muted-foreground">{name}</dt>
                        <dd className="wrap-break-word">{String(value)}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="text-muted-foreground">Nothing yet</p>
                )}
              </div>
            </details>

            <details className="group" open={activity.length > 0}>
              <summary className="cursor-pointer px-4 py-3 font-medium">
                Tools, knowledge and changes
              </summary>
              <div className="px-4 pb-4 text-sm">
                {activity.length ? (
                  <ol className="flex flex-col gap-2">
                    {activity.map((event, i) => (
                      <li
                        key={i}
                        className={
                          event.type === "backchannel"
                            ? "px-2"
                            : "rounded-lg border p-2"
                        }
                      >
                        <Activity event={event} />
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-muted-foreground">Nothing yet</p>
                )}
              </div>
            </details>

            <details className="group" open={latency !== undefined}>
              <summary className="cursor-pointer px-4 py-3 font-medium">
                Reply latency
              </summary>
              <div className="px-4 pb-4 text-sm">
                {latency ? (
                  <LatencySummary latency={latency} />
                ) : (
                  <p className="text-muted-foreground">
                    No reply timing event yet
                  </p>
                )}
              </div>
            </details>
          </div>
        </aside>
      </div>
    </section>
  );
}
