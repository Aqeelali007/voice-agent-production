"use client";

import { SendHorizontalIcon, SparklesIcon } from "lucide-react";
import { useActionState, useEffect, useOptimistic, useRef } from "react";

import {
  type BuilderState,
  retryAction,
  sendMessageAction,
} from "@/app/(app)/agents/[id]/builder/actions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ChatMessage } from "@/server/builder/model";

/** The builder chat: the user's messages, the builder's replies, and the message box. */
export function Conversation({
  agentId,
  messages,
}: {
  agentId: string;
  messages: ChatMessage[];
}) {
  const [shown, addShown] = useOptimistic(messages, (state, text: string) => [
    ...state,
    { role: "user" as const, text },
  ]);
  const [sendState, send, sending] = useActionState(
    async (previous: BuilderState, form: FormData) => {
      addShown(String(form.get("message") ?? "").trim());
      return sendMessageAction(agentId, previous, form);
    },
    {},
  );
  const [retryState, retry, retrying] = useActionState(
    () => retryAction(agentId),
    {},
  );
  const pending = sending || retrying;
  const error = (retrying ? undefined : retryState.error) ?? sendState.error;
  const unanswered = !pending && messages.at(-1)?.role === "user";

  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" }); // newer browsers return a Promise here; don't return it
  }, [shown.length, pending]);

  return (
    <section
      aria-label="Conversation with the builder"
      className="flex min-h-0 flex-col rounded-xl border bg-card"
    >
      <ol
        aria-live="polite"
        className="flex min-h-64 flex-1 flex-col gap-3 overflow-y-auto p-4"
      >
        {shown.map((m, i) =>
          m.role === "user" ? (
            <li
              key={i}
              className="ml-auto max-w-[85%] rounded-xl rounded-br-sm bg-primary px-3 py-2 whitespace-pre-wrap text-primary-foreground"
            >
              <span className="sr-only">You: </span>
              {m.text}
            </li>
          ) : (
            <li
              key={i}
              className="flex max-w-[85%] gap-2 rounded-xl rounded-bl-sm bg-muted px-3 py-2 whitespace-pre-wrap"
            >
              <SparklesIcon
                className="mt-0.5 size-4 shrink-0 text-primary"
                aria-hidden
              />
              <span>
                <span className="sr-only">Builder: </span>
                {m.text}
              </span>
            </li>
          ),
        )}
        {pending && (
          <li className="flex w-fit gap-2 rounded-xl rounded-bl-sm bg-muted px-3 py-2 text-muted-foreground">
            <SparklesIcon
              className="mt-0.5 size-4 shrink-0 text-primary motion-safe:animate-pulse"
              aria-hidden
            />
            Thinking…
          </li>
        )}
        <li ref={end} aria-hidden className="h-0" />
      </ol>

      <div className="flex flex-col gap-2 border-t p-3">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {unanswered && (
          <form action={retry}>
            <Button type="submit" variant="outline" size="sm">
              Ask the builder again
            </Button>
          </form>
        )}
        <form action={send} className="flex items-end gap-2">
          <label htmlFor="message" className="sr-only">
            Message to the builder
          </label>
          <Textarea
            id="message"
            name="message"
            rows={2}
            required
            placeholder="Answer, or add anything the agent should know…"
            disabled={pending}
            className="min-h-0 flex-1 resize-none"
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <Button
            type="submit"
            size="icon"
            aria-label="Send"
            disabled={pending}
          >
            <SendHorizontalIcon aria-hidden />
          </Button>
        </form>
      </div>
    </section>
  );
}
