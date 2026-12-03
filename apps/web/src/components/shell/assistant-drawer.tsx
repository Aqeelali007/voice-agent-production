"use client";

import { MicIcon, SendIcon, SparklesIcon } from "lucide-react";
import { useState } from "react";

import { SampleBadge } from "@/components/sample-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { SAMPLE_ASSISTANT } from "@/lib/sample";
import { cn } from "@/lib/utils";

type Message = { from: "you" | "assistant"; text: string };

/** A canned answer: the matching suggestion's reply, else the preview note. Never calls a model. */
function replyTo(text: string) {
  const asked = text.trim().toLowerCase();
  return (
    SAMPLE_ASSISTANT.suggestions.find((s) => s.prompt.toLowerCase() === asked)
      ?.reply ?? SAMPLE_ASSISTANT.fallback
  );
}

/** The round assistant button and its right-side chat drawer (a preview with sample replies). */
export function AssistantDrawer() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");

  const ask = (text: string) => {
    if (!text.trim()) return;
    setMessages((m) => [
      ...m,
      { from: "you", text },
      { from: "assistant", text: replyTo(text) },
    ]);
    setDraft("");
  };

  return (
    <Sheet>
      <SheetTrigger
        render={
          <Button
            size="icon-lg"
            className="size-10 rounded-full shadow-md"
            aria-label="Open assistant"
          />
        }
      >
        <SparklesIcon aria-hidden />
      </SheetTrigger>
      <SheetContent side="right" className="gap-0 sm:max-w-md">
        <SheetHeader className="border-b">
          <div className="flex items-center gap-2 pr-8">
            <SheetTitle>Assistant</SheetTitle>
            <SampleBadge />
          </div>
          <SheetDescription>
            A preview: replies are sample answers, not a live AI.
          </SheetDescription>
        </SheetHeader>

        <div
          aria-live="polite"
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
        >
          <Bubble from="assistant">{SAMPLE_ASSISTANT.greeting}</Bubble>
          {messages.length === 0 && (
            <div className="flex flex-wrap gap-2">
              {SAMPLE_ASSISTANT.suggestions.map(({ prompt }) => (
                <Button
                  key={prompt}
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  onClick={() => ask(prompt)}
                >
                  {prompt}
                </Button>
              ))}
            </div>
          )}
          {messages.map((m, i) => (
            <Bubble key={i} from={m.from}>
              {m.text}
            </Bubble>
          ))}
        </div>

        <form
          className="flex items-center gap-2 border-t p-3"
          onSubmit={(event) => {
            event.preventDefault();
            ask(draft);
          }}
        >
          <Input
            aria-label="Message the assistant"
            placeholder="Ask anything…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled
            aria-label="Speak (not available in the preview)"
            title="Voice input isn't available in the preview"
          >
            <MicIcon aria-hidden />
          </Button>
          <Button
            type="submit"
            size="icon"
            aria-label="Send"
            disabled={!draft.trim()}
          >
            <SendIcon aria-hidden />
          </Button>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function Bubble({
  from,
  children,
}: {
  from: Message["from"];
  children: React.ReactNode;
}) {
  return (
    <p
      className={cn(
        "max-w-[85%] rounded-xl px-3 py-2",
        from === "you"
          ? "self-end bg-primary text-primary-foreground"
          : "self-start bg-muted",
      )}
    >
      <span className="sr-only">
        {from === "you" ? "You: " : "Assistant: "}
      </span>
      {children}
    </p>
  );
}
