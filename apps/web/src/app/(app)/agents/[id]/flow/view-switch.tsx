import Link from "next/link";

import { cn } from "@/lib/utils";

const VIEWS = [
  { id: "simple", label: "Simple", path: "flow/simple" },
  { id: "detailed", label: "Detailed", path: "flow" },
] as const;

/** Switches between the simple and the detailed view of the same call flow. */
export function FlowViewSwitch({
  agentId,
  current,
}: {
  agentId: string;
  current: (typeof VIEWS)[number]["id"];
}) {
  return (
    <nav
      aria-label="Call flow view"
      className="flex shrink-0 rounded-lg border p-0.5 text-sm"
    >
      {VIEWS.map((view) => (
        <Link
          key={view.id}
          href={`/agents/${agentId}/${view.path}`}
          aria-current={view.id === current ? "page" : undefined}
          className={cn(
            "rounded-md px-2.5 py-0.5",
            view.id === current
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          {view.label}
        </Link>
      ))}
    </nav>
  );
}
