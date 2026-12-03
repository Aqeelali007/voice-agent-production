import Link from "next/link";

import { Card, CardContent } from "@/components/ui/card";
import { EMPLOYEES, HIRE, HOME, NAV_GROUPS } from "@/components/shell/nav";

import { UiKitSection } from "./ui-kit-section";

const TOKENS = [
  { name: "Background", token: "bg-background", className: "bg-background" },
  { name: "Raised", token: "bg-card", className: "bg-card" },
  { name: "Sunken", token: "bg-muted", className: "bg-muted" },
  { name: "Accent", token: "bg-primary", className: "bg-primary" },
  { name: "Champagne", token: "bg-highlight", className: "bg-highlight" },
  {
    name: "Champagne soft",
    token: "bg-highlight-soft",
    className: "bg-highlight-soft",
  },
  { name: "Success", token: "bg-success-soft", className: "bg-success-soft" },
  { name: "Warning", token: "bg-warning-soft", className: "bg-warning-soft" },
] as const;

export function UiKitFoundations() {
  const navigation = [
    { label: "Start", items: [HOME] },
    { label: "Agents", items: [EMPLOYEES, HIRE] },
    ...NAV_GROUPS,
  ];

  return (
    <>
      <UiKitSection
        title="Foundations"
        description="An alabaster canvas, white panels on warm hairlines, ink actions and one Muted Champagne highlight, compact spacing and 8px controls paired with 12px panels."
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {TOKENS.map((item) => (
            <div
              key={item.token}
              className="flex items-center gap-3 rounded-xl border bg-card p-3 shadow-xs"
            >
              <span
                aria-hidden
                className={`size-10 shrink-0 rounded-lg border ${item.className}`}
              />
              <span>
                <span className="block text-xs font-medium">{item.name}</span>
                <code className="text-[0.6875rem] text-muted-foreground">
                  {item.token}
                </code>
              </span>
            </div>
          ))}
        </div>
        <Card>
          <CardContent className="grid gap-5 md:grid-cols-[1.3fr_1fr]">
            <div className="grid content-start gap-1">
              <p className="font-heading text-2xl">
                Calm, precise, operational.
              </p>
              <p className="text-muted-foreground">
                Instrument Serif headings over Inter body text, compact
                4px-based spacing, clear labels and tabular numeric detail.
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <dt className="text-muted-foreground">Control radius</dt>
                <dd className="mt-1 inline-flex rounded-lg border px-2 py-1">
                  8px
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Panel radius</dt>
                <dd className="mt-1 inline-flex rounded-xl border px-2 py-1">
                  12px
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-muted-foreground">Motion</dt>
                <dd>Brief, purposeful and reduced when requested.</dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </UiKitSection>

      <UiKitSection
        title="Application navigation"
        description="Use the existing route model and active-page semantics. Collapsed and mobile behavior is supplied by the application shell."
      >
        <nav
          aria-label="UI kit navigation reference"
          className="grid gap-3 rounded-xl border bg-card p-3 shadow-xs sm:grid-cols-2 lg:grid-cols-4"
        >
          {navigation.map((group) => (
            <div key={group.label} className="min-w-0">
              <p className="px-2 py-1 text-[0.6875rem] font-medium tracking-wide text-muted-foreground uppercase">
                {group.label}
              </p>
              <ul className="grid gap-1">
                {group.items.map(({ href, label, icon: Icon }) => (
                  <li key={href}>
                    <Link
                      href={href}
                      className="flex min-h-8 items-center gap-2 rounded-lg border border-transparent px-2 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40"
                    >
                      <Icon aria-hidden className="size-4 shrink-0" />
                      <span className="truncate">{label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </UiKitSection>
    </>
  );
}
