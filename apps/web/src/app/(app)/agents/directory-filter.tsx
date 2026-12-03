"use client";

import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";

export type DirectoryGroup = "online" | "offline" | "setup" | "archived";

export type DirectoryItem = {
  id: string;
  group: DirectoryGroup;
  /** Lower-cased text the search matches: name, role, description, voice, languages. */
  text: string;
  row: React.ReactNode;
};

const GROUP_LABELS: Record<DirectoryGroup, string> = {
  online: "Online",
  offline: "Offline",
  setup: "Setting up",
  archived: "Archived",
};

/** Rows in the chosen status group whose text holds every word of the query. */
export function filterDirectory<Item extends Omit<DirectoryItem, "row">>(
  items: Item[],
  group: DirectoryGroup | "all",
  query: string,
) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(
    (i) =>
      (group === "all" || i.group === group) &&
      words.every((w) => i.text.includes(w)),
  );
}

/** Search and status filter over rows the server already rendered; filtering is in the browser, no new query. */
export function DirectoryFilter({
  items,
  header,
}: {
  items: DirectoryItem[];
  header: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<DirectoryGroup | "all">("all");

  const count = (g: DirectoryGroup) =>
    items.filter((i) => i.group === g).length;
  const groups = (Object.keys(GROUP_LABELS) as DirectoryGroup[]).filter(
    (g) => g !== "archived" || count(g) > 0,
  );
  const shown = filterDirectory(items, group, query);
  const filtered = shown.length !== items.length;

  return (
    <>
      <div className="mb-3 flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative min-w-0 sm:w-72">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search AI employees"
            placeholder="Search by name, role, voice…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-11 pl-8 sm:h-8"
          />
        </div>
        <div className="max-w-full overflow-x-auto [scrollbar-width:none]">
          <SegmentedControl
            aria-label="Filter by status"
            value={group}
            onValueChange={setGroup}
            className="h-11 sm:h-8"
            options={[
              { value: "all", label: `All ${items.length}` },
              ...groups.map((g) => ({
                value: g,
                label: (
                  <>
                    {GROUP_LABELS[g]}
                    <span className="ml-1.5 tabular-nums opacity-70">
                      {count(g)}
                    </span>
                  </>
                ),
              })),
            ]}
          />
        </div>
      </div>

      <p role="status" className="sr-only">
        {filtered
          ? `${shown.length} of ${items.length} AI employees shown`
          : ""}
      </p>

      <div className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs">
        {header}
        {shown.length > 0 ? (
          <ul
            aria-label="AI employee directory"
            role="list"
            className="divide-y"
          >
            {shown.map((item) => (
              <li key={item.id} className="min-w-0">
                {item.row}
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
            <p className="font-medium">No AI employees match</p>
            <p className="text-sm text-muted-foreground">
              Try another search or status.
            </p>
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 sm:min-h-8"
              onClick={() => {
                setQuery("");
                setGroup("all");
              }}
            >
              Clear filters
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
