import {
  ArrowRightIcon,
  CheckIcon,
  GitBranchIcon,
  MicIcon,
  WrenchIcon,
} from "lucide-react";
import Link from "next/link";

import { Brand } from "@/components/brand";
import { ButtonLink } from "@/components/button-link";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const SECTION_LINKS = [
  ["#how-it-works", "How it works"],
  ["#examples", "Examples"],
  ["#capabilities", "Capabilities"],
  ["#security", "Security"],
] as const;

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-20 border-b bg-background/80 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-8 px-4">
        <Link href="/" className="rounded-md">
          <Brand />
        </Link>
        <nav
          aria-label="Sections"
          className="hidden gap-6 text-muted-foreground md:flex"
        >
          {SECTION_LINKS.map(([href, label]) => (
            <a
              key={href}
              href={href}
              className="rounded-sm transition-colors hover:text-foreground"
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <ButtonLink href="/sign-in" variant="ghost">
            Sign in
          </ButtonLink>
          <ButtonLink href="/dashboard" className="hidden sm:inline-flex">
            Get started
          </ButtonLink>
        </div>
      </div>
    </header>
  );
}

// Facts about how the product works, not claims about results.
const HERO_POINTS = [
  "Sign in with Google",
  "Test in your browser",
  "Nothing goes live until you approve it",
];

export function Hero() {
  return (
    <section className="relative overflow-hidden border-b bg-glow">
      <div className="relative mx-auto flex max-w-6xl flex-col gap-14 px-4 pt-16 pb-16 md:pt-24 md:pb-20">
        <div className="mx-auto flex max-w-3xl flex-col items-center gap-6 text-center motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-700">
          <Badge variant="outline" className="h-6 px-3 text-muted-foreground">
            AI voice agents for Telugu, Hindi and English calls
          </Badge>
          <h1 className="text-5xl leading-[1.1] tracking-[-0.03em] text-balance sm:text-6xl md:text-7xl">
            Describe the voice agent you need. AI designs the whole call.
          </h1>
          <p className="max-w-2xl text-base text-pretty text-muted-foreground sm:text-lg">
            Tell us about your business in plain words. You get a complete
            agent: a call flow you can see and edit, your documents as its
            knowledge, and a voice you choose. Test it in your browser, and
            approve it before it takes a single call.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <ButtonLink href="/dashboard" size="lg" className="h-10 px-4">
              Build your first AI voice agent
              <ArrowRightIcon aria-hidden />
            </ButtonLink>
            <ButtonLink
              href="#how-it-works"
              size="lg"
              variant="outline"
              className="h-10 px-4"
            >
              See how it works
            </ButtonLink>
          </div>
          <ul className="flex flex-wrap justify-center gap-x-5 gap-y-2 text-muted-foreground">
            {HERO_POINTS.map((point) => (
              <li key={point} className="flex items-center gap-1.5">
                <CheckIcon
                  className="size-4 text-highlight-foreground"
                  aria-hidden
                />
                {point}
              </li>
            ))}
          </ul>
        </div>
        <AgentPreview />
      </div>
    </section>
  );
}

// The agent workspace's own tabs (agents/[id]/_components/employee-tabs.tsx), shortened.
const PREVIEW_TABS = [
  "Overview",
  "Call script",
  "Training",
  "Actions",
  "Voice",
];
const PREVIEW_BRANCHES = ["Delivery status", "New order", "Complaint"];

/**
 * A still of the agent workspace: its call script beside a browser test call. Illustrative content,
 * shaped like the real screens; it carries no numbers, so it makes no performance claims.
 */
function AgentPreview() {
  return (
    <figure className="mx-auto w-full max-w-5xl motion-safe:animate-in motion-safe:fade-in motion-safe:duration-1000">
      <figcaption className="sr-only">
        Illustration: an agent&apos;s call script beside a test call in the
        browser.
      </figcaption>
      <div
        aria-hidden
        className="overflow-hidden rounded-2xl border-gradient text-left shadow-elevated"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3">
          <span className="font-semibold">Gas supplier agent</span>
          <Badge variant="warning">Awaiting approval</Badge>
          <span className="ml-auto text-xs text-muted-foreground">
            Telugu · English
          </span>
        </div>
        <div className="flex gap-1 overflow-hidden border-b px-3 text-muted-foreground">
          {PREVIEW_TABS.map((tab) => (
            <span
              key={tab}
              className={cn(
                "shrink-0 border-b-2 border-transparent px-2 py-2",
                tab === "Call script" && "border-primary text-foreground",
              )}
            >
              {tab}
            </span>
          ))}
        </div>
        <div className="grid md:grid-cols-[1fr_1.1fr]">
          <div className="flex flex-col gap-3 border-b bg-card/60 p-4 md:border-r md:border-b-0">
            <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <GitBranchIcon className="size-3.5" />
              Call script
            </p>
            <ol className="flex flex-col gap-2.5">
              <PreviewStep>Call received</PreviewStep>
              <PreviewStep>Greeting in Telugu</PreviewStep>
              <PreviewStep current>What does the caller need?</PreviewStep>
              <li className="flex flex-wrap gap-1.5 pl-5">
                {PREVIEW_BRANCHES.map((branch, i) => (
                  <span
                    key={branch}
                    className={cn(
                      "rounded-md border bg-background px-2 py-0.5 text-xs",
                      i === 0 && "border-primary text-primary",
                    )}
                  >
                    {branch}
                  </span>
                ))}
              </li>
              <PreviewStep>Checks the delivery status</PreviewStep>
              <PreviewStep>Close the call and save a summary</PreviewStep>
            </ol>
          </div>
          <div className="flex flex-col gap-3 bg-background/60 p-4">
            <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <MicIcon className="size-3.5" />
              Test call · live transcript
            </p>
            <div className="flex flex-col gap-2">
              <p className="max-w-[85%] rounded-xl rounded-bl-sm bg-muted px-3 py-2">
                Namaskaram! This is the delivery desk. How can I help?
              </p>
              <p className="ml-auto max-w-[85%] rounded-xl rounded-br-sm bg-primary px-3 py-2 text-primary-foreground">
                Where is my cylinder? I ordered it yesterday.
              </p>
              <p className="flex w-fit items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-xs text-muted-foreground">
                <WrenchIcon className="size-3.5 text-primary" />
                Ran: check delivery status
              </p>
              <p className="max-w-[85%] rounded-xl rounded-bl-sm bg-muted px-3 py-2">
                It&apos;s out for delivery and should reach you this afternoon.
              </p>
            </div>
            <p className="mt-auto flex items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
              <span className="size-2 rounded-full bg-primary motion-safe:animate-pulse" />
              On step: Delivery status
            </p>
          </div>
        </div>
      </div>
    </figure>
  );
}

function PreviewStep({
  children,
  current = false,
}: {
  children: React.ReactNode;
  current?: boolean;
}) {
  return (
    <li className="flex items-center gap-3">
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          current ? "bg-primary ring-4 ring-primary/15" : "bg-border",
        )}
      />
      <span className={current ? "font-medium" : "text-muted-foreground"}>
        {children}
      </span>
    </li>
  );
}
