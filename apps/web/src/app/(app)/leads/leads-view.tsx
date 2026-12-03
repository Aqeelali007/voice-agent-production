"use client";

import { PhoneIcon, SearchIcon, SearchXIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { StatTiles } from "@/components/stat-tiles";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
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
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { SAMPLE_CALLS, SAMPLE_LEADS } from "@/lib/sample/data";
import { leadStats } from "@/lib/sample/derive";
import {
  filterLeads,
  INTERESTS,
  LEAD_SORTS,
  type LeadFilters,
  type LeadRow,
  type LeadSort,
  leadRows,
  priorityOrder,
} from "@/lib/sample/leads";

// Leads, from sample data until leads have a backend: tiles, search, sort, filter chips and four views.

const ROWS = leadRows(SAMPLE_LEADS, SAMPLE_CALLS);
const STATS = leadStats(SAMPLE_LEADS, SAMPLE_CALLS);

const VIEWS = [
  { value: "pipeline", label: "Pipeline" },
  { value: "list", label: "List" },
  { value: "cards", label: "Cards" },
  { value: "priority", label: "Priority" },
] as const;
type View = (typeof VIEWS)[number]["value"];

const CHIPS = [
  { key: "qualified", label: "Qualified" },
  { key: "noResponse", label: "No response" },
  { key: "hotOnly", label: "Hot only" },
  { key: "callback", label: "Pending callback" },
] as const;
type Chip = (typeof CHIPS)[number]["key"];

const INTEREST_BADGE = {
  Hot: "info",
  Warm: "secondary",
  Cold: "outline",
} as const;
const OUTCOME_BADGE = {
  Qualified: "success",
  "No response": "warning",
} as const;

const when = (r: LeadRow) =>
  `${r.lastDaysAgo === 0 ? "Today" : r.lastDaysAgo === 1 ? "Yesterday" : `${r.lastDaysAgo} days ago`}, ${r.lastTime}`;

export function LeadsView() {
  const searchId = useId();
  const sortId = useId();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<LeadSort>("recent");
  const [view, setView] = useState<View>("pipeline");
  const [chips, setChips] = useState<Set<Chip>>(new Set());

  const filters: LeadFilters = {
    query,
    sort,
    outcome: chips.has("qualified")
      ? "Qualified"
      : chips.has("noResponse")
        ? "No response"
        : undefined,
    hotOnly: chips.has("hotOnly"),
    callback: chips.has("callback"),
  };
  const shown = filterLeads(ROWS, filters);
  const filtered = query.trim() !== "" || chips.size > 0;
  const credits = shown.reduce((sum, r) => sum + r.credits, 0);

  function toggle(chip: Chip) {
    setChips((now) => {
      const next = new Set(now);
      if (next.has(chip)) next.delete(chip);
      else {
        next.add(chip);
        // one outcome at a time
        if (chip === "qualified") next.delete("noResponse");
        if (chip === "noResponse") next.delete("qualified");
      }
      return next;
    });
  }
  const clear = () => {
    setQuery("");
    setChips(new Set());
  };

  return (
    <div className="flex flex-col gap-4">
      <StatTiles
        tiles={[
          {
            label: "Total leads",
            value: STATS.total,
            note: "Everyone your employee spoke to",
          },
          {
            label: "Qualified",
            value: STATS.qualified,
            note: "Their latest call qualified",
          },
          {
            label: "Pending callback",
            value: STATS.pendingCallback,
            note: "Asked to be called back",
          },
          { label: "Hot", value: STATS.hot, note: "Most likely to book" },
        ]}
      />

      <div className="flex flex-wrap items-end gap-3">
        <div className="grid w-full gap-2 sm:w-64">
          <Label htmlFor={searchId} className="sr-only">
            Search leads
          </Label>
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
              placeholder="Search name, number or need"
              className="pl-8"
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor={sortId} className="text-muted-foreground">
            Sort
          </Label>
          <NativeSelect
            id={sortId}
            value={sort}
            onChange={(e) => setSort(e.target.value as LeadSort)}
          >
            {Object.entries(LEAD_SORTS).map(([key, label]) => (
              <NativeSelectOption key={key} value={key}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <SegmentedControl
          aria-label="View"
          className="ml-auto"
          options={VIEWS}
          value={view}
          onValueChange={setView}
        />
      </div>

      <div
        role="group"
        aria-label="Filters"
        className="flex flex-wrap items-center gap-2"
      >
        {CHIPS.map((chip) => {
          const on = chips.has(chip.key);
          return (
            <button
              key={chip.key}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(chip.key)}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-full border px-3 text-xs font-medium outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                on
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {chip.label}
              {on && <XIcon aria-hidden className="size-3" />}
            </button>
          );
        })}
      </div>

      <p
        className="flex flex-wrap items-center gap-x-2 text-muted-foreground"
        aria-live="polite"
      >
        <span>
          {shown.length} lead{shown.length === 1 ? "" : "s"} · {credits} credits
          used
        </span>
        {filtered && (
          <Button
            variant="link"
            size="sm"
            className="h-auto px-0"
            onClick={clear}
          >
            Clear filters
          </Button>
        )}
      </p>

      {shown.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchXIcon />
            </EmptyMedia>
            <EmptyTitle>No leads match</EmptyTitle>
            <EmptyDescription>
              Try another search or fewer filters.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={clear}>
              Clear filters
            </Button>
          </EmptyContent>
        </Empty>
      ) : view === "pipeline" ? (
        <div className="grid gap-4 lg:grid-cols-3">
          {INTERESTS.map((interest) => {
            const column = shown.filter((r) => r.interest === interest);
            return (
              <Card key={interest} className="min-w-0">
                <CardHeader>
                  <CardTitle>{interest}</CardTitle>
                  <Badge variant="secondary" className="ml-auto">
                    {column.length}
                  </Badge>
                </CardHeader>
                {column.length ? (
                  <ul
                    tabIndex={0}
                    aria-label={`${interest} leads`}
                    className="flex max-h-[28rem] flex-col gap-2 overflow-y-auto p-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    {column.map((r) => (
                      <li key={r.id}>
                        <LeadCard lead={r} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="p-4 text-muted-foreground">
                    No {interest.toLowerCase()} leads here.
                  </p>
                )}
              </Card>
            );
          })}
        </div>
      ) : view === "list" ? (
        <Card>
          <Table>
            <caption className="sr-only">
              Leads, {LEAD_SORTS[sort].toLowerCase()}
            </caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Lead</TableHead>
                <TableHead scope="col">Interest</TableHead>
                <TableHead scope="col">Outcome</TableHead>
                <TableHead scope="col">Captured</TableHead>
                <TableHead scope="col" className="text-right">
                  Calls
                </TableHead>
                <TableHead scope="col" className="text-right">
                  Credits
                </TableHead>
                <TableHead scope="col">Last contacted</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Avatar
                        name={r.name}
                        letters={2}
                        shape="round"
                        className="size-7"
                      />
                      <div className="min-w-0">
                        <p className="font-medium">{r.name}</p>
                        <p className="font-mono text-xs text-muted-foreground">
                          {r.phone}
                        </p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={INTEREST_BADGE[r.interest]}>
                      {r.interest}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {r.outcome ? (
                      <Badge variant={OUTCOME_BADGE[r.outcome]}>
                        {r.outcome}
                      </Badge>
                    ) : (
                      "–"
                    )}
                  </TableCell>
                  <TableCell>{r.captured ?? "–"}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.calls}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.credits}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {when(r)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : view === "cards" ? (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((r) => (
            <li key={r.id}>
              <LeadCard lead={r} withSummary />
            </li>
          ))}
        </ul>
      ) : (
        <ol className="flex max-w-3xl flex-col gap-2">
          {priorityOrder(shown).map((r, i) => (
            <li key={r.id} className="flex items-start gap-3">
              <span className="mt-3 w-5 shrink-0 text-right text-sm text-muted-foreground tabular-nums">
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <LeadCard lead={r} withSummary />
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function LeadCard({
  lead,
  withSummary,
}: {
  lead: LeadRow;
  withSummary?: boolean;
}) {
  return (
    <article className="flex flex-col gap-2 rounded-lg border bg-card p-3 shadow-xs">
      <div className="flex items-center gap-2">
        <Avatar name={lead.name} letters={2} shape="round" className="size-8" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-medium">{lead.name}</h3>
          <p className="font-mono text-xs text-muted-foreground">
            {lead.phone}
          </p>
        </div>
        <Badge variant={INTEREST_BADGE[lead.interest]}>{lead.interest}</Badge>
      </div>
      {withSummary && lead.summary && (
        <p className="text-muted-foreground">{lead.summary}</p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {lead.captured && <Badge variant="outline">{lead.captured}</Badge>}
        {lead.outcome && (
          <Badge variant={OUTCOME_BADGE[lead.outcome]}>{lead.outcome}</Badge>
        )}
        {lead.pendingCallback && <Badge variant="info">Callback</Badge>}
      </div>
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <PhoneIcon aria-hidden className="size-3" />
        {lead.calls} call{lead.calls === 1 ? "" : "s"} · {when(lead)}
      </p>
    </article>
  );
}
