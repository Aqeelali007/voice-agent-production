"use client";

import {
  BellIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  MoonIcon,
  SearchIcon,
  SunIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { Suspense, use, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import type { ShellData } from "./load-shell";
import { ALL_PAGES, currentSection } from "./nav";
import { startTour } from "./tour";

type Shell = Promise<ShellData | null>;

/**
 * The main panel's top bar: sidebar toggle and breadcrumb (workspace / section) on the left,
 * search, live calls and tools on the right.
 */
export function TopBar({
  shell,
  onSearch,
}: {
  shell: Shell;
  onSearch: () => void;
}) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-card/80 px-3 backdrop-blur-sm">
      <SidebarTrigger />
      {/* my-auto centres it: the separator's own data-vertical:self-stretch outranks self-center */}
      <Separator orientation="vertical" className="my-auto h-4" />
      <nav aria-label="Breadcrumb" className="min-w-0">
        <ol className="flex min-w-0 items-center gap-1.5">
          <li className="min-w-0 truncate text-muted-foreground">
            <Suspense fallback={<Skeleton className="h-4 w-32" />}>
              <WorkspaceName shell={shell} />
            </Suspense>
          </li>
          <Suspense>
            <SectionCrumb />
          </Suspense>
        </ol>
      </nav>
      <div className="ml-auto flex items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          onClick={onSearch}
          aria-keyshortcuts="Meta+K Control+K"
          className="mr-1 hidden w-52 justify-start font-normal text-muted-foreground md:inline-flex lg:w-64"
        >
          <SearchIcon aria-hidden />
          Search or jump to…
          <kbd className="ml-auto rounded border bg-muted px-1 font-sans text-xs text-muted-foreground">
            ⌘K
          </kbd>
        </Button>
        <Suspense fallback={<LivePill count={0} loading />}>
          <LiveCalls shell={shell} />
        </Suspense>
        <Button
          variant="outline"
          size="sm"
          className="ml-1 hidden sm:inline-flex"
          onClick={startTour}
        >
          Take the tour
        </Button>
        <HelpButton />
        <ThemeToggle />
        <Notifications />
      </div>
    </header>
  );
}

function WorkspaceName({ shell }: { shell: Shell }) {
  const data = use(shell);
  return <span className="truncate font-medium">{data?.workspace}</span>;
}

/** The current section after the workspace; usePathname suspends on pages with unknown params. */
function SectionCrumb() {
  const current = currentSection(usePathname());
  const label = ALL_PAGES.find((page) => page.href === current)?.label;
  if (!label) return null;
  return (
    <>
      <li aria-hidden className="hidden text-muted-foreground sm:block">
        <ChevronRightIcon className="size-3.5" />
      </li>
      <li aria-current="page" className="hidden truncate font-medium sm:block">
        {label}
      </li>
    </>
  );
}

function LiveCalls({ shell }: { shell: Shell }) {
  const data = use(shell);
  return <LivePill count={data?.onCalls ?? 0} />;
}

/** How many calls were in progress when the page loaded; links to them. */
function LivePill({ count, loading }: { count: number; loading?: boolean }) {
  return (
    <Link
      href="/calls?outcome=in_progress"
      title="Calls in progress when this page loaded"
      aria-busy={loading || undefined}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-xs font-medium whitespace-nowrap outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/40 motion-reduce:transition-none"
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          count > 0
            ? "bg-success motion-safe:animate-pulse"
            : "bg-muted-foreground/50",
        )}
      />
      {loading ? "…" : count} on calls
    </Link>
  );
}

function HelpButton() {
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="icon-sm" aria-label="Help" />}
      >
        <CircleHelpIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="grid gap-3">
        <div className="grid gap-1">
          <PopoverTitle>Help</PopoverTitle>
          <PopoverDescription>
            Shortcuts that work on every page.
          </PopoverDescription>
        </div>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2">
          <dt>Search and jump anywhere</dt>
          <dd>
            <kbd className="rounded border px-1 text-xs">⌘K</kbd>
          </dd>
          <dt>Show or hide the sidebar</dt>
          <dd>
            <kbd className="rounded border px-1 text-xs">⌘B</kbd>
          </dd>
        </dl>
        <p className="text-xs text-muted-foreground">
          On Windows, use Ctrl instead of ⌘.
        </p>
      </PopoverContent>
    </Popover>
  );
}

const subscribeNever = () => () => {};

/** Light or dark; the icon is picked by CSS so the first render needs no theme. */
function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  const dark = resolvedTheme === "dark";
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Dark mode"
      aria-pressed={mounted ? dark : undefined}
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      <MoonIcon aria-hidden className="dark:hidden" />
      <SunIcon aria-hidden className="hidden dark:block" />
    </Button>
  );
}

function Notifications() {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label="Notifications" />
        }
      >
        <BellIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="grid justify-items-center gap-1 py-8 text-center"
      >
        <BellIcon aria-hidden className="mb-2 size-5 text-muted-foreground" />
        <PopoverTitle>Notifications aren&apos;t connected yet</PopoverTitle>
        <PopoverDescription>
          Alerts about calls and credits will show up here once they are.
        </PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}
