"use client";

import { InfoIcon, ReceiptTextIcon } from "lucide-react";
import { useState } from "react";

import { ButtonLink } from "@/components/button-link";
import { SampleBadge } from "@/components/sample-badge";
import { Badge } from "@/components/ui/badge";
import { Card, CardAction, CardHeader, CardTitle } from "@/components/ui/card";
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
import type { CreditKind } from "@/db/schema";
import { formatCredits, formatPaise } from "@/lib/credits";
import { formatDate, formatDateTime, formatSeconds } from "@/lib/format";
import {
  RUPEES_PER_CREDIT,
  SAMPLE_AGENT,
  SAMPLE_CALLS,
  type Tier,
  TIERS,
} from "@/lib/sample/data";
import { callTotals } from "@/lib/sample/derive";
import { formatRupees } from "@/lib/sample/topup";
import type { creditOverview } from "@/server/billing/credits";

// Credits & billing: the workspace's real balance, spending and statement (its credit ledger), and, from sample
// data until calls are charged, spending by employee and what calls cost. One credit is ₹1.

type Credits = Awaited<ReturnType<typeof creditOverview>>;

const KIND_LABELS: Record<CreditKind, string> = {
  topup: "Top-up",
  number_purchase: "Phone number",
  number_renewal: "Phone number renewal",
  refund: "Refund",
  adjustment: "Adjustment",
  call_minutes: "Call",
};
const RANGES = [
  { value: "1", label: "24 hours" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
] as const;
type Range = (typeof RANGES)[number]["value"];

const credits = (paise: number) =>
  `${formatCredits(paise)} credit${paise === 100 ? "" : "s"}`;

export function BillingView({
  credits: account,
  pricing,
}: {
  credits: Credits;
  pricing: { paisePerMinute: number; minMinutes: number } | null; // null: no call price set yet
}) {
  const [range, setRange] = useState<Range>("30");
  const inRange = SAMPLE_CALLS.filter((c) => c.daysAgo < Number(range));
  const totals = callTotals(inRange);
  const employees = [{ ...SAMPLE_AGENT, ...totals }]; // one employee in the sample workspace

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* one panel, figures split by hairlines: each draws its top and left edge, the panel clips the outer ones */}
      <div className="min-w-0 overflow-hidden rounded-xl border bg-card shadow-elevated">
        <dl className="-mt-px -ml-px grid min-w-0 grid-cols-2 lg:grid-cols-4">
          <Tile label="Balance" value={credits(account.balancePaise)}>
            {account.balancePaise === 0 && (
              <Badge variant="warning">No credits</Badge>
            )}
            {formatPaise(account.balancePaise)}
          </Tile>
          <Tile
            label="Spent in 24 hours"
            value={credits(account.spent24hPaise)}
          >
            {formatPaise(account.spent24hPaise)}
          </Tile>
          <Tile label="Spent in 30 days" value={credits(account.spent30dPaise)}>
            {formatPaise(account.spent30dPaise)}
          </Tile>
          <Tile
            label="Last top-up"
            value={
              account.lastTopUp ? credits(account.lastTopUp.paise) : "None yet"
            }
          >
            {account.lastTopUp && formatDate(account.lastTopUp.at)}
          </Tile>
        </dl>
      </div>

      <Tabs defaultValue="overview">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="statement">Statement</TabsTrigger>
          <TabsTrigger value="details">Billing details</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle>Spending by employee</CardTitle>
                <CardAction className="flex items-center gap-2">
                  <SampleBadge />
                  <SegmentedControl
                    aria-label="Spending period"
                    options={RANGES}
                    value={range}
                    onValueChange={setRange}
                  />
                </CardAction>
              </CardHeader>
              <dl className="grid grid-cols-3 gap-2 p-4 sm:gap-3">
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

            {pricing ? (
              <Card className="h-fit">
                <CardHeader>
                  <CardTitle>What calls cost</CardTitle>
                </CardHeader>
                <p className="flex items-baseline justify-between px-4 py-3">
                  <span className="font-medium">Calls on numbers from us</span>
                  <span className="tabular-nums">
                    {formatPaise(pricing.paisePerMinute)}
                    <span className="text-muted-foreground"> / min</span>
                  </span>
                </p>
                <div className="m-4 mt-0 flex gap-2 rounded-lg bg-muted p-3">
                  <InfoIcon
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  />
                  <ul className="flex flex-col gap-1 text-muted-foreground">
                    <li>Charged from your credits per started minute.</li>
                    <li>
                      A call starts only with at least{" "}
                      {formatPaise(pricing.minMinutes * pricing.paisePerMinute)}{" "}
                      ({pricing.minMinutes} minutes) of credits.
                    </li>
                    <li>
                      Calls on your own Vobiz account aren&apos;t charged here.
                    </li>
                  </ul>
                </div>
              </Card>
            ) : (
              <Card className="h-fit">
                <CardHeader>
                  <CardTitle>What calls cost</CardTitle>
                  <CardAction>
                    <SampleBadge />
                  </CardAction>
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
                    <li>
                      Credits are used by the second while a call is talking.
                    </li>
                    <li>Each call uses at least 3 credits.</li>
                    <li>
                      When credits run out, calls pause until you add more.
                    </li>
                  </ul>
                </div>
              </Card>
            )}
          </div>
        </TabsContent>

        <TabsContent value="statement">
          <Card>
            <Table>
              <caption className="sr-only">
                Statement: top-ups and spending, newest first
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
                {account.entries.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={3} className="text-muted-foreground">
                      Nothing yet. Top-ups and what credits are spent on will
                      show here.
                    </TableCell>
                  </TableRow>
                )}
                {account.entries.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      <time dateTime={row.at.toISOString()}>
                        {formatDateTime(row.at)}
                      </time>
                    </TableCell>
                    <TableCell>
                      {row.description ?? KIND_LABELS[row.kind]}
                    </TableCell>
                    <TableCell
                      className={
                        row.paise > 0
                          ? "text-right text-success tabular-nums"
                          : "text-right tabular-nums"
                      }
                    >
                      {row.paise > 0
                        ? `+${formatCredits(row.paise)}`
                        : `−${formatCredits(-row.paise)}`}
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
    <div className="flex min-w-0 flex-col gap-1 border-t border-l px-4 py-4 sm:px-5">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="truncate text-2xl font-semibold tracking-tight tabular-nums">
        {value}
      </dd>
      <dd className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {children}
      </dd>
    </div>
  );
}

function MiniTile({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="min-w-0 rounded-lg border bg-muted/30 px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
