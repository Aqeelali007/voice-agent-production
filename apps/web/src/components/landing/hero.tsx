import { ArrowRightIcon, GitBranchIcon, SparklesIcon } from "lucide-react";
import Link from "next/link";

import { Brand } from "@/components/brand";
import { ButtonLink } from "@/components/button-link";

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

export function Hero() {
  return (
    <section className="relative overflow-hidden border-b">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_55%_at_50%_0%,color-mix(in_oklab,var(--accent)_18%,transparent),transparent)]"
      />
      <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 md:py-24 lg:grid-cols-[1.1fr_1fr]">
        <div className="flex flex-col items-start gap-6 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-700">
          <p className="rounded-full border bg-card px-3 py-1 text-xs text-muted-foreground">
            AI voice agents for Telugu, Hindi and English calls
          </p>
          <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
            Describe the voice agent you need. AI designs the whole call.
          </h1>
          <p className="max-w-xl text-base text-pretty text-muted-foreground">
            Tell us about your business in plain words. You get a complete
            agent: a call flow you can see and edit, your documents as its
            knowledge, and a voice you choose. Test it in your browser, and
            approve it before it takes a single call.
          </p>
          <div className="flex flex-wrap gap-3">
            <ButtonLink href="/dashboard" size="lg">
              Build your first AI voice agent
              <ArrowRightIcon aria-hidden />
            </ButtonLink>
            <ButtonLink href="#how-it-works" size="lg" variant="outline">
              See how it works
            </ButtonLink>
          </div>
        </div>
        <BuilderPreview />
      </div>
    </section>
  );
}

const PREVIEW_BRANCHES = [
  "Delivery status",
  "New order",
  "Complaint",
  "Question",
];

/** A still of the agent builder: a description going in, a call flow coming out. */
function BuilderPreview() {
  return (
    <figure className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-sm motion-safe:animate-in motion-safe:fade-in motion-safe:duration-1000">
      <figcaption className="sr-only">
        Example: the agent builder turning a business description into a call
        flow.
      </figcaption>
      <div className="flex flex-col gap-2">
        <p className="ml-auto max-w-[85%] rounded-xl rounded-br-sm bg-primary px-3 py-2 text-primary-foreground">
          We supply commercial gas cylinders in Hyderabad. Customers call to
          order, check deliveries and complain.
        </p>
        <p className="flex max-w-[85%] gap-2 rounded-xl rounded-bl-sm bg-muted px-3 py-2">
          <SparklesIcon
            className="mt-0.5 size-4 shrink-0 text-primary"
            aria-hidden
          />
          Should the agent place orders itself, or only take the details for
          your team?
        </p>
      </div>
      <div className="rounded-lg border bg-background p-3">
        <p className="mb-3 flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <GitBranchIcon className="size-3.5" aria-hidden />
          Generated call flow
        </p>
        <ol className="flex flex-col gap-2">
          <PreviewStep>Call received</PreviewStep>
          <PreviewStep>Greeting in Telugu</PreviewStep>
          <PreviewStep current>What does the caller need?</PreviewStep>
          <li className="flex flex-wrap gap-1.5 pl-5">
            {PREVIEW_BRANCHES.map((branch) => (
              <span
                key={branch}
                className="rounded-md border bg-card px-2 py-0.5 text-xs"
              >
                {branch}
              </span>
            ))}
          </li>
          <PreviewStep>Close the call and save a summary</PreviewStep>
        </ol>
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
        aria-hidden
        className={
          current
            ? "size-2 rounded-full bg-primary motion-safe:animate-pulse"
            : "size-2 rounded-full bg-border"
        }
      />
      <span className={current ? "font-medium" : "text-muted-foreground"}>
        {children}
      </span>
    </li>
  );
}
