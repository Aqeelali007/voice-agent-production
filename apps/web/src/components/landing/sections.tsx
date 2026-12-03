import {
  ActivityIcon,
  ArrowRightIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  GitBranchIcon,
  KeyRoundIcon,
  LanguagesIcon,
  type LucideIcon,
  ShieldCheckIcon,
  UserRoundIcon,
  WrenchIcon,
} from "lucide-react";

import Link from "next/link";

import { Brand } from "@/components/brand";
import { ButtonLink } from "@/components/button-link";

/** One landing section: an anchor target with a short intro, then its content. */
export function LandingSection({
  id,
  eyebrow,
  title,
  description,
  children,
}: {
  id: string;
  eyebrow: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="scroll-mt-14 border-b"
    >
      <div className="mx-auto max-w-6xl px-4 py-16 md:py-20">
        <div className="mb-10 flex max-w-2xl flex-col gap-3">
          <p className="text-xs font-medium tracking-wide text-highlight-foreground uppercase">
            {eyebrow}
          </p>
          <h2
            id={`${id}-title`}
            className="text-3xl leading-[1.15] tracking-[-0.02em] text-balance sm:text-4xl md:text-5xl"
          >
            {title}
          </h2>
          <p className="text-base text-pretty text-muted-foreground">
            {description}
          </p>
        </div>
        {children}
      </div>
    </section>
  );
}

const STEPS = [
  [
    "Describe it",
    "Say what your business does and what the agent should handle. The builder asks only what it still needs to know.",
  ],
  [
    "Review the call flow",
    "See every step the agent will take as a flow you can click, edit, branch and reorder. Add your documents so it answers from them.",
  ],
  [
    "Test it in your browser",
    "Talk to it, or type. Watch the live transcript, the step it's on, the tools it calls, and how fast it replies.",
  ],
  [
    "Approve, then go live",
    "Nothing takes calls until you approve it. Then switch it on or off whenever you like; edits never change a live call.",
  ],
] as const;

export function HowItWorks() {
  return (
    <ol className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
      {STEPS.map(([title, text], i) => (
        <li
          key={title}
          className="flex flex-col gap-3 rounded-xl border bg-card p-5 shadow-elevated"
        >
          <span className="grid size-8 place-items-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground">
            {i + 1}
          </span>
          <h3 className="font-heading text-xl">{title}</h3>
          <p className="text-muted-foreground">{text}</p>
        </li>
      ))}
    </ol>
  );
}

const CAPABILITIES: [LucideIcon, string, string][] = [
  [
    GitBranchIcon,
    "Designs the whole call",
    "Greetings, questions, branches, confirmations and endings, built from your description, not a template.",
  ],
  [
    BookOpenIcon,
    "Answers from your documents",
    "Price lists, policies and FAQs become its knowledge, with each answer traceable to its source.",
  ],
  [
    WrenchIcon,
    "Gets things done",
    "Places orders, books appointments, checks deliveries and opens tickets through the systems you connect.",
  ],
  [
    UserRoundIcon,
    "Knows when to hand over",
    "Escalates to a person when the caller needs one, with the reason and the details already collected.",
  ],
  [
    LanguagesIcon,
    "Speaks like your callers",
    "Everyday Telugu, Hindi and English, including the way people mix them in one sentence.",
  ],
  [
    ActivityIcon,
    "Shows you every call",
    "Transcripts, outcomes, tool results and response times for each call, in your dashboard.",
  ],
];

export function Capabilities() {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {CAPABILITIES.map(([Icon, title, text]) => (
        <li
          key={title}
          className="flex flex-col gap-2 rounded-xl border bg-card p-5 shadow-elevated transition-colors hover:border-highlight"
        >
          <span className="mb-1 grid size-9 place-items-center rounded-lg bg-highlight-soft text-highlight-foreground">
            <Icon className="size-5" aria-hidden />
          </span>
          <h3 className="font-heading text-xl">{title}</h3>
          <p className="text-muted-foreground">{text}</p>
        </li>
      ))}
    </ul>
  );
}

const LANGUAGES = [
  ["తెలుగు", "Telugu"],
  ["हिन्दी", "Hindi"],
  ["English", "Indian English"],
  ["Mixed", "Telugu–English, Hindi–English"],
] as const;

export function LanguagesAndVoices() {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <ul className="grid grid-cols-2 gap-3">
        {LANGUAGES.map(([native, name]) => (
          <li
            key={name}
            className="flex flex-col gap-1 rounded-xl border bg-card p-4 shadow-elevated"
          >
            <span
              lang={
                native === "తెలుగు" ? "te" : native === "हिन्दी" ? "hi" : "en"
              }
              className="text-xl font-semibold"
            >
              {native}
            </span>
            <span className="text-muted-foreground">{name}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-col justify-center gap-3 rounded-xl border-gradient p-6 shadow-elevated">
        <h3 className="font-heading text-xl">
          Voices you can hear before you choose
        </h3>
        <p className="text-muted-foreground">
          Pick from 261 natural Indian voices, or bring your own cloned voice.
          Preview any of them before you choose. The voice you test in the
          browser is exactly the voice your callers hear.
        </p>
      </div>
    </div>
  );
}

const SAFEGUARDS: [LucideIcon, string, string][] = [
  [
    ShieldCheckIcon,
    "Your data stays in your workspace",
    "Every record belongs to one workspace, and the database itself refuses to show it to anyone else.",
  ],
  [
    KeyRoundIcon,
    "Credentials stay secret",
    "Keys for your systems are encrypted and never shown to the AI or sent to a browser.",
  ],
  [
    CheckCircle2Icon,
    "Nothing goes live without you",
    "Agents take calls only after you approve them, and an approved version never changes under a live call.",
  ],
  [
    UserRoundIcon,
    "Honest with callers",
    "If a caller asks whether they're talking to a person, the agent says it's an AI assistant.",
  ],
];

export function Security() {
  return (
    <ul className="grid gap-4 sm:grid-cols-2">
      {SAFEGUARDS.map(([Icon, title, text]) => (
        <li
          key={title}
          className="flex gap-4 rounded-xl border bg-card p-5 shadow-elevated"
        >
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-highlight-soft text-highlight-foreground">
            <Icon className="size-5" aria-hidden />
          </span>
          <div className="flex flex-col gap-1">
            <h3 className="font-heading text-xl">{title}</h3>
            <p className="text-muted-foreground">{text}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function FinalCta() {
  return (
    <div className="relative flex flex-col items-center gap-5 overflow-hidden rounded-2xl border-gradient px-6 py-14 text-center shadow-elevated">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-glow"
      />
      <h2 className="relative text-3xl leading-[1.15] tracking-[-0.02em] text-balance sm:text-4xl md:text-5xl">
        Your first agent starts with one sentence.
      </h2>
      <p className="relative max-w-lg text-base text-muted-foreground">
        Sign in with Google, describe your business, and see the call flow your
        agent would follow.
      </p>
      <ButtonLink href="/dashboard" size="lg" className="relative h-10 px-4">
        Build your first AI voice agent
        <ArrowRightIcon aria-hidden />
      </ButtonLink>
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <Brand />
        <nav aria-label="Footer" className="flex gap-5">
          <a href="#security" className="rounded-sm hover:text-foreground">
            Security
          </a>
          <Link href="/sign-in" className="rounded-sm hover:text-foreground">
            Sign in
          </Link>
        </nav>
      </div>
    </footer>
  );
}
