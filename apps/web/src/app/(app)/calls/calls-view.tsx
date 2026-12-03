"use client";

import {
  Columns3Icon,
  DownloadIcon,
  SearchIcon,
  SearchXIcon,
} from "lucide-react";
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

export const SORTS = {
  newest: {
    label: "Newest first",
    by: (a: CallRow, b: CallRow) => b.startedAt - a.startedAt,
  },
  oldest: {
    label: "Oldest first",
    by: (a: CallRow, b: CallRow) => a.startedAt - b.startedAt,
  },
  longest: {
    label: "Longest first",
    by: (a: CallRow, b: CallRow) => (b.seconds ?? -1) - (a.seconds ?? -1),
  },
  shortest: {
    label: "Shortest first",
    by: (a: CallRow, b: CallRow) =>
      (a.seconds ?? Infinity) - (b.seconds ?? Infinity),
  },
};
type Sort = keyof typeof SORTS;
type Kind = (typeof KINDS)[number]["value"];

export function selectCallRows(
  rows: CallRow[],
  {
    query,
    kind,
    sort,
  }: {
    query: string;
    kind: Kind;
    sort: Sort;
  },
) {
  const term = query.trim().toLowerCase();
  return rows
    .filter((row) => kind === "all" || row.phone === (kind === "phone"))
    .filter(
      (row) =>
        !term ||
        [row.agent, row.user ?? "", row.result, row.language, row.kind].some(
          (value) => value.toLowerCase().includes(term),
        ),
    )
    .sort(SORTS[sort].by);
}

export function visibleCallColumns(hidden: Set<ColumnKey>) {
  return COLUMNS.filter((column) => !hidden.has(column.key));
}

export function buildCallUrl(
  pathname: string,
  current: URLSearchParams,
  id: string | null,
) {
  const next = new URLSearchParams(current);
  if (id) next.set("call", id);
  else next.delete("call");
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export function CallsView({
  rows,
  filters,
  notes,
  detail,
}: {
  rows: CallRow[];
  filters: React.ReactNode; // the server's filter form
  notes: React.ReactNode;
  detail: { id: string; node: React.ReactNode } | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const searchId = useId();
  const sortId = useId();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [sort, setSort] = useState<Sort>("newest");
  const [hidden, setHidden] = useState<Set<ColumnKey>>(new Set(["version"]));
  const callInUrl = searchParams.get("call");
  const openId =
    callInUrl &&
    (detail?.id === callInUrl || rows.some((row) => row.id === callInUrl))
      ? callInUrl
      : null;

  const shown = useMemo(
    () => selectCallRows(rows, { query, kind, sort }),
    [rows, query, kind, sort],
  );
  const columns = visibleCallColumns(hidden);

  function open(id: string | null) {
    router.replace(
      buildCallUrl(pathname, new URLSearchParams(searchParams), id),
      { scroll: false },
    );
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
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="min-w-0 overflow-hidden">
        <div className="p-3 sm:p-4">{filters}</div>
        <div className="grid min-w-0 gap-3 border-t bg-muted/20 p-3 sm:p-4 lg:grid-cols-[minmax(14rem,1fr)_auto] lg:items-end">
          <div className="flex min-w-0 flex-wrap items-end gap-3">
            <div className="grid w-full min-w-0 basis-full flex-none gap-1.5 sm:min-w-56 sm:w-auto sm:basis-auto">
              <Label htmlFor={searchId}>Search these calls</Label>
              <div className="relative min-w-0">
                <SearchIcon
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  id={searchId}
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Agent, person, outcome…"
                  className="h-10 min-w-0 w-full pl-8 sm:h-8"
                />
              </div>
            </div>
            <SegmentedControl
              aria-label="Kind of call"
              options={KINDS}
              value={kind}
              onValueChange={setKind}
              className="w-full max-w-full sm:w-auto"
            />
          </div>

          <div
            className="grid min-w-0 grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center lg:justify-end"
            aria-label="Call list tools"
          >
            <div className="col-span-2 flex min-w-0 items-center gap-2 sm:col-span-1">
              <Label htmlFor={sortId} className="text-muted-foreground">
                Sort
              </Label>
              <NativeSelect
                id={sortId}
                value={sort}
                onChange={(event) => setSort(event.target.value as Sort)}
                className="h-10 min-w-0 flex-1 sm:h-8 sm:flex-none"
              >
                {Object.entries(SORTS).map(([key, option]) => (
                  <NativeSelectOption key={key} value={key}>
                    {option.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    variant="outline"
                    className="min-h-11 w-full sm:min-h-8 sm:w-auto"
                  />
                }
              >
                <Columns3Icon aria-hidden />
                Columns
              </PopoverTrigger>
              <PopoverContent className="w-52">
                <fieldset className="grid gap-2">
                  <legend className="mb-1 text-xs text-muted-foreground">
                    Columns to show
                  </legend>
                  {COLUMNS.map((column) => (
                    <Label key={column.key} className="min-h-7 font-normal">
                      <Checkbox
                        checked={!hidden.has(column.key)}
                        onCheckedChange={(on) =>
                          setHidden((current) => {
                            const next = new Set(current);
                            if (on) next.delete(column.key);
                            else next.add(column.key);
                            return next;
                          })
                        }
                      />
                      {column.label}
                    </Label>
                  ))}
                </fieldset>
              </PopoverContent>
            </Popover>
            <Button
              variant="outline"
              onClick={exportCsv}
              disabled={shown.length === 0}
              className="min-h-11 min-w-0 w-full sm:min-h-8 sm:w-auto"
            >
              <DownloadIcon aria-hidden />
              <span className="truncate">Export {shown.length} (CSV)</span>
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
        <>
          <ul
            aria-label="Calls on mobile"
            role="list"
            className="min-w-0 divide-y overflow-hidden rounded-xl border bg-card md:hidden"
          >
            {shown.map((row) => (
              <li key={row.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => open(row.id)}
                  aria-haspopup="dialog"
                  className="grid min-h-11 min-w-0 w-full gap-3 p-4 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 motion-reduce:transition-none"
                >
                  <span className="flex min-w-0 items-start justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">
                        {row.agent}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {row.when}
                      </span>
                    </span>
                    {!hidden.has("result") && (
                      <Badge
                        variant={OUTCOME_BADGE[row.outcome]}
                        className="shrink-0"
                      >
                        {row.result}
                      </Badge>
                    )}
                  </span>
                  <span className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-3">
                    {columns
                      .filter((column) => column.key !== "result")
                      .map((column) => (
                        <MobileDetail
                          key={column.key}
                          label={column.label}
                          value={column.value(row) || "–"}
                          mono={column.key === "version"}
                        />
                      ))}
                  </span>
                  <span className="sr-only">Open call details</span>
                </button>
              </li>
            ))}
          </ul>

          <Card
            className="hidden min-w-0 overflow-hidden md:block"
            role="region"
            aria-label="Calls on desktop"
          >
            <Table>
              <caption className="sr-only">
                Calls, {SORTS[sort].label.toLowerCase()}. Select a call to see
                its details.
              </caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">When</TableHead>
                  <TableHead scope="col">Agent</TableHead>
                  {columns.map((column) => (
                    <TableHead key={column.key} scope="col">
                      {column.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((row) => (
                  <TableRow
                    key={row.id}
                    onClick={() => open(row.id)}
                    data-state={row.id === openId ? "selected" : undefined}
                    className="cursor-pointer"
                  >
                    <TableCell className="whitespace-nowrap">
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          open(row.id);
                        }}
                        aria-haspopup="dialog"
                        aria-label={`Open ${row.agent} call from ${row.when}`}
                        className="rounded-sm font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        {row.when}
                      </button>
                    </TableCell>
                    <TableCell className="max-w-56 truncate font-medium">
                      {row.agent}
                    </TableCell>
                    {columns.map((column) => (
                      <TableCell key={column.key} className="max-w-48">
                        {column.key === "result" ? (
                          <Badge variant={OUTCOME_BADGE[row.outcome]}>
                            {row.result}
                          </Badge>
                        ) : (
                          <span
                            className={
                              column.key === "version"
                                ? "font-mono text-xs tabular-nums"
                                : "block truncate"
                            }
                          >
                            {column.value(row) || "–"}
                          </span>
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </>
      )}

      <Sheet
        open={openId !== null}
        onOpenChange={(isOpen) => !isOpen && open(null)}
      >
        <SheetContent className="w-full overflow-hidden motion-reduce:transition-none data-[side=right]:sm:max-w-lg">
          <SheetHeader className="border-b pr-12">
            <SheetTitle>{openRow?.agent ?? "Call"}</SheetTitle>
            <SheetDescription>
              {openRow
                ? `${openRow.when} · ${openRow.kind}${openRow.user ? ` · Started by ${openRow.user}` : ""}`
                : "One call's details"}
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-24">
            <CallDrawerBody selected={openId} detail={detail} />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function MobileDetail({
  label,
  value,
  mono,
}: {
  label: string;
  value: string | number;
  mono: boolean;
}) {
  return (
    <span className="min-w-0">
      <span className="block text-xs text-muted-foreground">{label}</span>
      <span
        className={`mt-0.5 truncate text-sm ${mono ? "font-mono text-xs tabular-nums" : ""}`}
      >
        {value}
      </span>
    </span>
  );
}

export function CallDrawerBody({
  selected,
  detail,
}: {
  selected: string | null;
  detail: { id: string; node: React.ReactNode } | null;
}) {
  if (detail && detail.id === selected) return detail.node;

  return (
    <div
      role="status"
      aria-label="Loading the call"
      className="grid gap-4 py-4"
    >
      <p className="sr-only">Loading call details</p>
      <Skeleton className="h-6 w-40 motion-reduce:animate-none" />
      <Skeleton className="h-20 motion-reduce:animate-none" />
      <Skeleton className="h-32 motion-reduce:animate-none" />
      <Skeleton className="h-48 motion-reduce:animate-none" />
    </div>
  );
}
