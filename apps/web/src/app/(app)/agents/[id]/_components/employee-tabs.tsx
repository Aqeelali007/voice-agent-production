"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";

const TABS = [
  { path: "", label: "Overview" },
  { path: "/calls", label: "Answer calls" },
  { path: "/flow", label: "Call script" },
  { path: "/training", label: "Training" },
  { path: "/tools", label: "Actions" },
  { path: "/outcomes", label: "Outcomes" },
  { path: "/voice", label: "Voice" },
  { path: "/settings", label: "Settings" },
] as const;

/** The employee page's sections as underline tabs; each is its own URL, so they're links marked with aria-current. */
export function EmployeeTabs({ agentId }: { agentId: string }) {
  const pathname = usePathname();
  const base = `/agents/${agentId}`;
  const isActive = (path: string) =>
    path
      ? pathname === base + path || pathname.startsWith(`${base}${path}/`)
      : pathname === base;

  return (
    <nav
      aria-label="Employee sections"
      className="flex min-w-0 max-w-full shrink-0 items-center gap-4 overflow-x-auto border-b px-4 [scrollbar-width:none] md:gap-5 md:px-6"
    >
      {TABS.map((tab) => {
        const active = isActive(tab.path);
        return (
          <Link
            key={tab.label}
            href={base + tab.path}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px inline-flex h-11 shrink-0 items-center border-b-2 text-sm font-medium whitespace-nowrap outline-none transition-colors focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50",
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
