"use client";

import { InfoIcon, ReceiptTextIcon } from "lucide-react";
import { useState } from "react";

import { ButtonLink } from "@/components/button-link";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardAction,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatSeconds } from "@/lib/format";
import {
  RUPEES_PER_CREDIT,
  SAMPLE_AGENT,
  SAMPLE_CALLS,
  SAMPLE_CREDITS,
  type Tier,
  TIERS,
} from "@/lib/sample/data";
import { callTotals, creditSummary, talkTimeLeft } from "@/lib/sample/derive";
import { formatRupees } from "@/lib/sample/topup";

// Credits & billing, from sample data until billing has a backend: the balance and spending, a statement, and
// what calls cost. Prices in ₹; one credit is RUPEES_PER_CREDIT rupees.

const SUMMARY = creditSummary(SAMPLE_CALLS, SAMPLE_CREDITS);
const RANGES = [
  { value: "1", label: "24 hours" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
] as const;
type Range = (typeof RANGES)[number]["value"];

const credits = (n: number) => `${n} credit${n === 1 ? "" : "s"}`;
const ago = (days: number) =>
  days === 0 ? "Today" : days === 1 ? "Yesterday" : `${days} days ago`;

export function BillingView() {
  const [range, setRange] = useState<Range>("30");
  const inRange = SAMPLE_CALLS.filter((c) => c.daysAgo < Number(range));
  const totals = callTotals(inRange);
  const employees = [{ ...SAMPLE_AGENT, ...totals }]; // one employee in the sample workspace
  const minutesLeft = Math.floor(
    talkTimeLeft(SUMMARY.balance, SAMPLE_AGENT.tier),
  );

  const statement = [
    ...SAMPLE_CALLS.map((c) => ({
      id: c.id,
      when: `${ago(c.daysAgo)}, ${c.time}`,
      order: c.daysAgo * 1e4 - Number(c.time.replace(":", "")),
      what: `Call with ${c.contact} (${formatSeconds(c.talkSeconds)})`,
      credits: -c.credits,
    })),
    {
      id: "topup",
      when: ago(SAMPLE_CREDITS.lastTopUp.daysAgo),
      order: SAMPLE_CREDITS.lastTopUp.daysAgo * 1e4,
      what: `Top-up, ${formatRupees(SAMPLE_CREDITS.lastTopUp.rupees)}`,
      credits: SAMPLE_CREDITS.lastTopUp.credits,
    },
  ].sort((a, b) => a.order - b.order);

  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile label="Balance" value={credits(SUMMARY.balance)}>
          {SUMMARY.low && <Badge variant="warning">Low balance</Badge>}
          <span>
            About {minutesLeft} min of {SAMPLE_AGENT.tier} talk
          </span>
        </Tile>
        <Tile label="Spent in 24 hours" value={credits(SUMMARY.spent24h)}>
          {formatRupees(SUMMARY.spent24h * RUPEES_PER_CREDIT)}
        </Tile>
        <Tile label="Spent in 30 days" value={credits(SUMMARY.spent30d)}>
          {formatRupees(SUMMARY.spent30d * RUPEES_PER_CREDIT)}
        </Tile>
        <Tile
          label="Last top-up"
          value={credits(SAMPLE_CREDITS.lastTopUp.credits)}
        >
          {formatRupees(SAMPLE_CREDITS.lastTopUp.rupees)} ·{" "}
          {ago(SAMPLE_CREDITS.lastTopUp.daysAgo).toLowerCase()}
        </Tile>
      </dl>

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="statement">Statement</TabsTrigger>
          <TabsTrigger value="details">Billing details</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle>Spending by employee</CardTitle>
                <CardAction>
                  <SegmentedControl
                    aria-label="Spending period"
                    options={RANGES}
                    value={range}
                    onValueChange={setRange}
                  />
                </CardAction>
              </CardHeader>
              <dl className="grid grid-cols-3 gap-3 p-4">
                <MiniTile label="Calls" value={totals.calls} />
                <MiniTile
                  label="Talk time"
                  value={formatSeconds(totals.talkSeconds)}
                />
                <MiniTile label="Credits used" value={totals.credits} />
              </dl>
              <Table>
                <caption className="sr-only">
                  Spending by employee in the last{" "}
                  {RANGES.find((r) => r.value === range)!.label}
                </caption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Employee</TableHead>
                    <TableHead scope="col" className="text-right">
                      Calls
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      Credits
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      Cost
                    </TableHead>
                    <TableHead scope="col" className="w-40">
                      Share
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {employees.map((e) => {
                    const share = totals.credits
                      ? (e.credits / totals.credits) * 100
                      : 0;
                    return (
                      <TableRow key={e.id}>
                        <TableCell>
                          <p className="font-medium">{e.name}</p>
                          <p className="text-xs text-muted-foreground">
                            {e.role}
                          </p>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {e.calls}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {e.credits}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatRupees(e.credits * RUPEES_PER_CREDIT)}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <Progress
                              value={share}
                              aria-label={`${e.name}'s share of spending`}
                              className="w-24"
                            />
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {Math.round(share)}%
                            </span>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Card>

            <Card className="h-fit">
              <CardHeader>
                <CardTitle>What calls cost</CardTitle>
              </CardHeader>
              <ul className="divide-y">
                {(Object.keys(TIERS) as Tier[]).map((tier) => (
                  <li
                    key={tier}
                    className="flex items-baseline justify-between px-4 py-3"
                  >
                    <span className="font-medium">{tier} voices</span>
                    <span className="tabular-nums">
                      {formatRupees(
                        TIERS[tier].creditsPerMinute * RUPEES_PER_CREDIT,
                      )}
                      <span className="text-muted-foreground"> / min</span>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="m-4 mt-0 flex gap-2 rounded-lg bg-muted p-3">
                <InfoIcon
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <ul className="flex flex-col gap-1 text-muted-foreground">
                  <li>One credit is {formatRupees(RUPEES_PER_CREDIT)}.</li>
                  <li>Credits are used by the second while a call is talking.</li>
                  <li>Each call uses at least 3 credits.</li>
                  <li>When credits run out, calls pause until you add more.</li>
                </ul>
              </div>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="statement">
          <Card>
            <Table>
              <caption className="sr-only">
                Statement: top-ups and calls, newest first
              </caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">When</TableHead>
                  <TableHead scope="col">What</TableHead>
                  <TableHead scope="col" className="text-right">
                    Credits
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {statement.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {row.when}
                    </TableCell>
                    <TableCell>{row.what}</TableCell>
                    <TableCell
                      className={
                        row.credits > 0
                          ? "text-right text-success tabular-nums"
                          : "text-right tabular-nums"
                      }
                    >
                      {row.credits > 0 ? `+${row.credits}` : `−${-row.credits}`}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>

        <TabsContent value="details">
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ReceiptTextIcon />
              </EmptyMedia>
              <EmptyTitle>No billing details yet</EmptyTitle>
              <EmptyDescription>
                Your business name, address and GSTIN will go on invoices once
                payments are connected.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <ButtonLink href="/settings" variant="outline">
                Go to settings
              </ButtonLink>
            </EmptyContent>
          </Empty>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Tile({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border bg-card p-4 shadow-xs">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold">{value}</dd>
      <dd className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {children}
      </dd>
    </div>
  );
}

function MiniTile({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg bg-muted px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
