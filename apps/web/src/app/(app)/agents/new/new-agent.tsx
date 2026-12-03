"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import {
  type Aside,
  canUse,
  createCreation,
  type Creation,
  type CreationStore,
  hasUnsaved,
  inputsIn,
  isWaiting,
  problemIn,
  textOf,
} from "@/app/(app)/agents/new/creation-store";
import { QuestionStep } from "@/app/(app)/agents/new/question-step";
import { ReviewStep } from "@/app/(app)/agents/new/review-step";
import { StartForm } from "@/app/(app)/agents/new/start-form";
import { CopyButton } from "@/app/(app)/developers/quickstart";
import { ButtonLink } from "@/components/button-link";
import { PageBody } from "@/components/page";
import { SetupProgress } from "@/components/setup-progress";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useConfirmLeave } from "@/hooks/use-confirm-leave";
import { sessionIdFrom } from "@/lib/creation";
import { cn } from "@/lib/utils";
import type { CreationInputs, CreationState } from "@/server/creation/creation";

/**
 * Making an agent, in three steps on one page. The session in the URL decides what it shows: without one it
 * starts fresh, even if Next has kept the last one's page. `session` and `loaded` are from the server's
 * render, so they're out of date once the URL changes here. `start` fills in a new session's form.
 */
export function NewAgent({
  session,
  loaded,
  start,
  configured,
}: {
  session: string | null;
  loaded: CreationState;
  start: CreationInputs;
  configured: boolean;
}) {
  const here = usePathname() === "/agents/new"; // false while Next keeps this page hidden
  const inUrl = sessionIdFrom(useSearchParams().get("session"));
  const [seen, setSeen] = useState(session);
  const [shown, setShown] = useState(() => ({
    creation: createCreation(session, loaded, start),
    visit: 0,
  }));
  // Compared with the last URL, not with the session: the first Generate sets its session just before the URL.
  if (here && inUrl !== seen) {
    setSeen(inUrl);
    if (inUrl !== shown.creation.getState().sessionId)
      setShown({
        creation: createCreation(
          inUrl,
          inUrl === session ? loaded : null,
          start,
        ),
        visit: shown.visit + 1,
      });
  }
  return (
    <Steps
      key={shown.visit}
      creation={shown.creation}
      configured={configured}
    />
  );
}

/** Keeps the page in step with its session. What it shows is CreationView. */
export function Steps({
  creation,
  configured,
}: {
  creation: CreationStore;
  configured: boolean;
}) {
  const state = useStore(creation);
  const router = useRouter();
  const { server, aside } = state;
  const waiting = isWaiting(state);
  const unsaved = hasUnsaved(state);
  const openAgent =
    server?.stage === "created" && aside.length === 0 ? server.agentId : null;
  const step = `${server?.stage} ${server && "position" in server ? server.position : ""}`;

  // Next hides a page that's left instead of closing it, and so may the browser when it opens another site.
  // Either way, it's closed here and opened again, since what it shows may be from an earlier visit.
  useEffect(() => {
    let leave = creation.open();
    const onHide = () => {
      creation.abandon(); // anything unsaved was asked about (below)
      leave();
    };
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) leave = creation.open();
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
      leave();
    };
  }, [creation]);
  useEffect(
    () => (waiting ? creation.watch() : undefined),
    [creation, waiting],
  );
  useEffect(() => {
    if (openAgent) router.replace(`/agents/${openAgent}`);
  }, [openAgent, router]);

  const focused = useRef(step);
  useEffect(() => {
    if (focused.current === step) return; // not when the page opens
    focused.current = step;
    document.getElementById("creation-step")?.focus();
  }, [step]);

  useConfirmLeave(unsaved);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    // useConfirmLeave stops a click on the document if the owner stays, so one that gets as far as the body
    // means they chose to leave without saving. These are the links it asks about.
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (
        link &&
        event.button === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        link.getAttribute("target") !== "_blank"
      )
        creation.abandon();
    };
    const { body } = document;
    window.addEventListener("beforeunload", warn);
    body.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      body.removeEventListener("click", onClick, true);
    };
  }, [creation, unsaved]);

  return (
    <CreationView creation={creation} state={state} configured={configured} />
  );
}

export function CreationView({
  creation,
  state,
  configured,
}: {
  creation: CreationStore;
  state: Creation;
  configured: boolean;
}) {
  const { server } = state;
  const current =
    server?.stage === "questions"
      ? "questions"
      : server?.stage === "review" || server?.stage === "created"
        ? "review"
        : "describe";
  return (
    <>
      <SetupProgress
        current={current}
        done={{
          describe: current !== "describe",
          questions: current === "review",
          review: server?.stage === "created",
        }}
      />
      <PageBody>
        <div
          className={cn(
            "mx-auto flex min-w-0 w-full flex-col gap-4",
            server?.stage !== "review" && "max-w-4xl",
          )}
        >
          {state.aside.map((item, i) => (
            <NotSaved
              key={`${i} ${item.field}`}
              item={item}
              usable={canUse(state, item) && state.acting === null}
              creation={creation}
            />
          ))}
          <Step creation={creation} state={state} configured={configured} />
        </div>
      </PageBody>
    </>
  );
}

function Step({
  creation,
  state,
  configured,
}: {
  creation: CreationStore;
  state: Creation;
  configured: boolean;
}) {
  const { server } = state;
  if (!server) return <Waiting loading error={problemIn(state)} />;
  switch (server.stage) {
    case "generating":
      return <Waiting loading={false} error={problemIn(state)} />;
    case "questions":
      return <QuestionStep creation={creation} state={state} server={server} />;
    case "review":
      return <ReviewStep creation={creation} state={state} server={server} />;
    case "created":
      return (
        <Card>
          <CardContent className="grid gap-3">
            <h2
              id="creation-step"
              tabIndex={-1}
              role="status"
              className="text-lg outline-none"
            >
              Your agent has been created
            </h2>
            <ButtonLink href={`/agents/${server.agentId}`} className="w-fit">
              Open the agent
            </ButtonLink>
          </CardContent>
        </Card>
      );
    default: {
      const failed = server.stage === "prompt" ? server.error : null;
      return (
        <StartForm
          inputs={inputsIn(state)}
          onChange={(inputs) => creation.edit("inputs", inputs)}
          onGenerate={creation.generate}
          error={problemIn(state) ?? failed}
          result={server.stage === "prompt" && !failed ? server.inputs : null}
          pending={state.acting !== null}
          disabled={!configured}
        />
      );
    }
  }
}

function Waiting({
  loading,
  error,
}: {
  loading: boolean;
  error: string | null;
}) {
  return (
    <Card>
      <CardContent className="grid gap-4">
        <div role="status" className="grid gap-1">
          <h2 id="creation-step" tabIndex={-1} className="text-lg outline-none">
            {loading ? "Loading your setup…" : "Building your agent…"}
          </h2>
          {!loading && (
            <p className="text-muted-foreground">
              This can take a few minutes. It&apos;s safe to refresh this page:
              your agent keeps building.
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="wrap-break-word text-destructive">
            {error}
          </p>
        )}
        <div aria-hidden className="grid gap-3">
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </CardContent>
    </Card>
  );
}

/** Text typed here that wasn't saved or used, until the owner decides what to do with it. */
function NotSaved({
  item,
  usable,
  creation,
}: {
  item: Aside;
  usable: boolean;
  creation: CreationStore;
}) {
  const text = textOf(item);
  return (
    <section
      aria-label={`Not saved: ${item.label}`}
      className="grid min-w-0 gap-3 rounded-xl border border-warning/30 bg-warning-soft p-4"
    >
      <p role="alert" className="wrap-break-word">
        <span className="font-medium">Not saved: {item.label}.</span> {item.why}{" "}
        {usable
          ? "Choose which version to keep."
          : "Copy your version if you still need it."}
      </p>
      <Textarea
        readOnly
        aria-label={`Your version: ${item.label}`}
        className="max-h-60 min-w-0 bg-card wrap-break-word"
        value={text}
      />
      <div className="flex flex-wrap gap-2">
        {usable && (
          <Button size="sm" onClick={() => creation.use(item)}>
            Use my version
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={() => creation.discard(item)}
        >
          {usable ? "Keep the saved version" : "Discard my version"}
        </Button>
        <CopyButton text={text} label={`Copy your version: ${item.label}`} />
      </div>
    </section>
  );
}
