"use client";

import { Columns3Icon, DownloadIcon, SearchIcon, SearchXIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Outcome } from "@/server/calls/filters";

import { toCsv } from "./csv";
import { OUTCOME_BADGE } from "./outcome-tone";

// The Conversations table: search, kind, sort, column choice and CSV over the rows the page loaded, and the call
// drawer. The drawer's content comes from the server for ?call=<id>; it opens at once with a skeleton meanwhile.

export type CallRow = {
  id: string;
  agent: string;
  version: number;
  user: string | null;
  kind: string;
  phone: boolean;
  result: string;
  outcome: Outcome;
  when: string;
  startedAt: number;
  seconds: number | null;
  length: string;
  language: string;
};

const COLUMNS = [
  { key: "kind", label: "Kind", value: (r: CallRow) => r.kind },
  { key: "result", label: "Outcome", value: (r: CallRow) => r.result },
  { key: "length", label: "Length", value: (r: CallRow) => r.length },
  { key: "language", label: "Language", value: (r: CallRow) => r.language },
  { key: "version", label: "Version", value: (r: CallRow) => r.version },
  { key: "user", label: "Started by", value: (r: CallRow) => r.user ?? "" },
] as const;
type ColumnKey = (typeof COLUMNS)[number]["key"];

const KINDS = [
  { value: "all", label: "All" },
  { value: "phone", label: "Phone calls" },
  { value: "test", label: "Test calls" },
] as const;

const SORTS = {
  newest: { label: "Newest first", by: (a: CallRow, b: CallRow) => b.startedAt - a.startedAt },
  oldest: { label: "Oldest first", by: (a: CallRow, b: CallRow) => a.startedAt - b.startedAt },
  longest: { label: "Longest first", by: (a: CallRow, b: CallRow) => (b.seconds ?? -1) - (a.seconds ?? -1) },
  shortest: { label: "Shortest first", by: (a: CallRow, b: CallRow) => (a.seconds ?? Infinity) - (b.seconds ?? Infinity) },
};
type Sort = keyof typeof SORTS;

export function CallsView({
  rows,
  filters,
  notes,
  initialOpen,
  detail,
}: {
  rows: CallRow[];
  filters: React.ReactNode; // the server's filter form
  notes: React.ReactNode;
  initialOpen: string | null;
  detail: { id: string; node: React.ReactNode } | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const searchId = useId();
  const sortId = useId();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<(typeof KINDS)[number]["value"]>("all");
  const [sort, setSort] = useState<Sort>("newest");
  const [hidden, setHidden] = useState<Set<ColumnKey>>(new Set(["version"]));
  const [openId, setOpenId] = useState(initialOpen);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter((r) => kind === "all" || r.phone === (kind === "phone"))
      .filter(
        (r) =>
          !q ||
          [r.agent, r.user ?? "", r.result, r.language, r.kind].some((s) =>
            s.toLowerCase().includes(q),
          ),
      )
      .sort(SORTS[sort].by);
  }, [rows, query, kind, sort]);
  const columns = COLUMNS.filter((c) => !hidden.has(c.key));

  function open(id: string | null) {
    setOpenId(id);
    const next = new URLSearchParams(searchParams);
    if (id) next.set("call", id);
    else next.delete("call");
    router.replace(`${pathname}?${next}`, { scroll: false });
  }

  function exportCsv() {
    const csv = toCsv([
      ["When", "Agent", ...columns.map((c) => c.label)],
      ...shown.map((r) => [r.when, r.agent, ...columns.map((c) => c.value(r))]),
    ]);
    // The byte-order mark makes Excel read UTF-8, so Telugu and Hindi names show as written.
    const url = URL.createObjectURL(
      new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `calls-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000); // after the download has started
  }

  const openRow = rows.find((r) => r.id === openId);
  const clear = () => {
    setQuery("");
    setKind("all");
  };

  return (
    <>
      <Card className="gap-4 p-4">
        {filters}
        <div className="flex flex-wrap items-end gap-3 border-t pt-4">
          <div className="grid w-full gap-2 sm:w-64">
            <Label htmlFor={searchId}>Search these calls</Label>
            <div className="relative">
              <SearchIcon
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id={searchId}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Agent, person, outcome…"
                className="pl-8"
              />
            </div>
          </div>
          <SegmentedControl
            aria-label="Kind of call"
            options={KINDS}
            value={kind}
            onValueChange={setKind}
          />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Label htmlFor={sortId} className="text-muted-foreground">
              Sort
            </Label>
            <NativeSelect
              id={sortId}
              value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}
            >
              {Object.entries(SORTS).map(([key, s]) => (
                <NativeSelectOption key={key} value={key}>
                  {s.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Popover>
              <PopoverTrigger render={<Button variant="outline" />}>
                <Columns3Icon aria-hidden />
                Columns
              </PopoverTrigger>
              <PopoverContent className="w-52">
                <fieldset className="grid gap-2">
                  <legend className="mb-1 text-xs text-muted-foreground">
                    Columns to show
                  </legend>
                  {COLUMNS.map((c) => (
                    <Label key={c.key} className="font-normal">
                      <Checkbox
                        checked={!hidden.has(c.key)}
                        onCheckedChange={(on) =>
                          setHidden((h) => {
                            const next = new Set(h);
                            if (on) next.delete(c.key);
                            else next.add(c.key);
                            return next;
                          })
                        }
                      />
                      {c.label}
                    </Label>
                  ))}
                </fieldset>
              </PopoverContent>
            </Popover>
            <Button
              variant="outline"
              onClick={exportCsv}
              disabled={shown.length === 0}
            >
              <DownloadIcon aria-hidden />
              {/* Exactly the rows shown: these filters, and at most the newest calls loaded. */}
              Export {shown.length} {shown.length === 1 ? "call" : "calls"} (CSV)
            </Button>
          </div>
        </div>
      </Card>

      {notes}

      {shown.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchXIcon />
            </EmptyMedia>
            <EmptyTitle>No calls match your search</EmptyTitle>
            <EmptyDescription>
              Try another word, or show every kind of call.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={clear}>
              Clear search
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <Card>
          <Table>
            <caption className="sr-only">
              Calls, {SORTS[sort].label.toLowerCase()}. Select a call to see
              its details.
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">When</TableHead>
                <TableHead scope="col">Agent</TableHead>
                {columns.map((c) => (
                  <TableHead key={c.key} scope="col">
                    {c.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow
                  key={r.id}
                  onClick={() => open(r.id)}
                  data-state={r.id === openId ? "selected" : undefined}
                  className="cursor-pointer"
                >
                  <TableCell className="whitespace-nowrap">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        open(r.id);
                      }}
                      className="rounded-sm font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      {r.when}
                    </button>
                  </TableCell>
                  <TableCell>{r.agent}</TableCell>
                  {columns.map((c) => (
                    <TableCell key={c.key}>
                      {c.key === "result" ? (
                        <Badge variant={OUTCOME_BADGE[r.outcome]}>
                          {r.result}
                        </Badge>
                      ) : (
                        <span
                          className={
                            c.key === "version" ? "font-mono text-xs" : undefined
                          }
                        >
                          {c.value(r) || "–"}
                        </span>
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      <Sheet open={openId !== null} onOpenChange={(o) => !o && open(null)}>
        <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-lg">
          <SheetHeader className="pr-12">
            <SheetTitle>
              {openRow ? `${openRow.agent} · ${openRow.when}` : "Call"}
            </SheetTitle>
            <SheetDescription>
              {openRow
                ? `${openRow.kind}${openRow.user ? `, by ${openRow.user}` : ""}`
                : "One call's details"}
            </SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">
            {detail && detail.id === openId ? (
              detail.node
            ) : (
              <div role="status" aria-label="Loading the call" className="grid gap-3">
                <Skeleton className="h-6 w-40" />
                <Skeleton className="h-16" />
                <Skeleton className="h-32" />
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
