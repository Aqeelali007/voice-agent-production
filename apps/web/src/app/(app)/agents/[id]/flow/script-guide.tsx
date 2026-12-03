"use client";

import { CircleCheckIcon } from "lucide-react";

import { CopyButton } from "@/app/(app)/developers/quickstart";
import { ButtonLink } from "@/components/button-link";
import { Button } from "@/components/ui/button";
import { jumpTo, type Todo } from "@/lib/flow/guide";
import { useFlow } from "@/lib/flow/store";

/** Where to go once the script is done, chosen on the server from the draft's other approval problems. */
export type NextStep = { href: string; label: string; why: string };

/** "Finish your call script": what's left, in call order, each with the way to fix it; live with unsaved edits. */
export function ScriptGuide({
  todos,
  next,
}: {
  todos: Todo[];
  next: NextStep;
}) {
  const dirty = useFlow((s) => s.dirty);
  const count = todos.length;

  return (
    <section
      aria-labelledby="script-guide"
      className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4"
    >
      <h2 id="script-guide" className="font-semibold">
        Finish your call script
      </h2>
      <p
        role="status"
        className={
          count ? "font-medium" : "flex items-center gap-2 font-medium"
        }
      >
        {count ? (
          `${count} thing${count === 1 ? "" : "s"} to finish before this script can be approved`
        ) : (
          <>
            <CircleCheckIcon aria-hidden className="size-4 shrink-0" />
            Complete: nothing left to do here
          </>
        )}
      </p>

      {count > 0 && (
        <ol className="flex min-w-0 flex-col gap-2">
          {todos.map((todo, i) => (
            <li
              key={i}
              className="flex min-w-0 gap-3 rounded-lg border bg-background p-3"
            >
              <span
                aria-hidden
                className="flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium"
              >
                {i + 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5 wrap-break-word [overflow-wrap:anywhere]">
                <p className="font-medium">{todo.what}</p>
                <p className="text-xs text-muted-foreground">{todo.where}</p>
                <p className="text-muted-foreground">{todo.how}</p>
                {todo.ask ? (
                  <AskBuilder sentence={todo.ask} />
                ) : (
                  todo.step && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-fit"
                      onClick={() => jumpTo(todo)}
                    >
                      Go to step: {todo.step.name}
                    </Button>
                  )
                )}
              </div>
            </li>
          ))}
        </ol>
      )}

      {count === 0 &&
        (dirty ? (
          <p className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
            Save your changes first: use Save below. Nothing counts until
            it&apos;s saved.
          </p>
        ) : (
          <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-background p-3">
            <h3 className="font-medium">Script is ready</h3>
            <p className="text-muted-foreground">{next.why}</p>
            <ButtonLink href={next.href} className="w-fit">
              {next.label}
            </ButtonLink>
          </div>
        ))}

      <details className="text-sm">
        <summary className="w-fit cursor-pointer font-medium">
          How this page works
        </summary>
        <ul className="mt-2 flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
          <li>
            A call goes through phases in order. Greeting and Close are
            required; the others are optional and can be turned off.
          </li>
          <li>
            Open a step to change its name, what the agent says and what it does
            there.
          </li>
          <li>
            Save puts your changes into a draft. Callers only get them after the
            draft is approved on the Review page.
          </li>
          <li>Steps and connections can&apos;t be changed by hand here.</li>
        </ul>
      </details>
    </section>
  );
}

function AskBuilder({ sentence }: { sentence: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="rounded-md border bg-muted/50 px-3 py-2">“{sentence}”</p>
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton text={sentence} label="Copy the suggested sentence" />
      </div>
    </div>
  );
}
