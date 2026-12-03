"use client";

import { ArrowDownIcon, ArrowUpIcon, PhoneOffIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type CallLogRow = {
  id: string;
  kind: string; // "Phone call", "Test call, typed"
  phone: boolean; // a call to a phone number, not a test call
  result: string; // callResult()
  failed: boolean;
  who: string | null; // the person who made a test call
  language: string | null;
  version: number;
  talkTime: string | null;
  seconds: number | null;
  when: string; // formatted on the server, in India time
  startedAt: number;
};

type SortKey = "startedAt" | "seconds";

/** This employee's calls: searched and sorted in the browser (the server already sent the newest 100). */
export function CallLog({ rows }: { rows: CallLogRow[] }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: "startedAt",
    desc: true,
  });
  const q = query.trim().toLowerCase();
  const shown = rows
    .filter(
      (r) =>
        !q ||
        [r.kind, r.result, r.who, r.language, r.id]
          .join(" ")
          .toLowerCase()
          .includes(q),
    )
    .toSorted((a, b) => {
      const diff = (a[sort.key] ?? -1) - (b[sort.key] ?? -1);
      return sort.desc ? -diff : diff;
    });

  if (rows.length === 0)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <PhoneOffIcon />
          </EmptyMedia>
          <EmptyTitle>No calls yet</EmptyTitle>
          <EmptyDescription>
            Calls and test calls with this employee show up here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );

  const header = (key: SortKey, label: string) => {
    const active = sort.key === key;
    return (
      <TableHead
        aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
      >
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          onClick={() => setSort({ key, desc: active ? !sort.desc : true })}
        >
          {label}
          {active &&
            (sort.desc ? (
              <ArrowDownIcon aria-hidden className="size-3.5" />
            ) : (
              <ArrowUpIcon aria-hidden className="size-3.5" />
            ))}
        </button>
      </TableHead>
    );
  };

  return (
    <div className="grid gap-3">
      <div className="px-4 pt-3">
        <label htmlFor="call-search" className="sr-only">
          Search calls
        </label>
        <Input
          id="call-search"
          type="search"
          placeholder="Search by result, language or ID"
          className="max-w-xs"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Call</TableHead>
            <TableHead>Result</TableHead>
            <TableHead>Language</TableHead>
            {header("seconds", "Talk time")}
            {header("startedAt", "When")}
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((r) => (
            <TableRow key={r.id}>
              <TableCell>
                <Badge
                  variant={r.phone ? "info" : "secondary"}
                  className="mr-2"
                >
                  {r.phone ? "Phone" : "Test"}
                </Badge>
                <Link
                  href={`/calls/${r.id}`}
                  className="font-medium underline-offset-2 hover:underline"
                >
                  {r.kind}
                </Link>
                <p className="text-xs text-muted-foreground">
                  {r.who && `${r.who} · `}version {r.version} ·{" "}
                  <span className="font-mono">{r.id.slice(0, 8)}</span>
                </p>
              </TableCell>
              <TableCell>
                <Badge variant={r.failed ? "destructive" : "outline"}>
                  {r.result}
                </Badge>
              </TableCell>
              <TableCell>{r.language ?? "–"}</TableCell>
              <TableCell className="tabular-nums">
                {r.talkTime ?? "–"}
              </TableCell>
              <TableCell className="whitespace-nowrap">{r.when}</TableCell>
            </TableRow>
          ))}
          {shown.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="text-muted-foreground">
                No call matches “{query}”.
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
