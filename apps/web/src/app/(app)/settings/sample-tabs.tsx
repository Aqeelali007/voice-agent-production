"use client";

import { DownloadIcon, PhoneOffIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { SampleBadge } from "@/components/sample-badge";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { consentCsv, consentLog, doNotCallError } from "@/lib/sample/settings";

// The client-side sample tabs of Settings. Nothing here is saved: there is no backend for these yet.

/** Numbers that are never called; added and removed in this browser tab only. */
export function DoNotCallList() {
  const [numbers, setNumbers] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  function add(event: React.FormEvent) {
    event.preventDefault();
    const problem = doNotCallError(input, numbers);
    setError(problem);
    if (problem) return;
    setNumbers((n) => [input.trim(), ...n]);
    setInput("");
  }

  return (
    <Card>
      <CardHeader>
        <div className="grid gap-0.5">
          <CardTitle className="flex items-center gap-2">
            Do-not-call list <SampleBadge />
          </CardTitle>
          <CardDescription>
            Your employees never call these numbers. Not saved yet: the list
            resets when you leave the page.
          </CardDescription>
        </div>
      </CardHeader>
      <form
        onSubmit={add}
        noValidate
        className="flex flex-wrap items-start gap-2 border-b px-4 py-3"
      >
        <div className="grid min-w-60 flex-1 gap-1">
          <label htmlFor="dnc-number" className="sr-only">
            Phone number
          </label>
          <Input
            id="dnc-number"
            type="tel"
            placeholder="+91 98450 12345"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "dnc-error" : undefined}
          />
          {error && (
            <p id="dnc-error" role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
        <Button type="submit">
          <PlusIcon data-icon="inline-start" aria-hidden />
          Add number
        </Button>
      </form>
      {numbers.length === 0 ? (
        <EmptyState
          className="rounded-t-none border-0"
          icon={PhoneOffIcon}
          title="No numbers blocked"
          text="Add anyone who asked not to be called, and no employee will ring them."
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Number</TableHead>
              <TableHead className="w-0">
                <span className="sr-only">Remove</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {numbers.map((n) => (
              <TableRow key={n}>
                <TableCell className="font-mono">{n}</TableCell>
                <TableCell>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${n}`}
                    onClick={() =>
                      setNumbers((all) => all.filter((x) => x !== n))
                    }
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

const CONSENT = consentLog();

/** The recording and AI notice played on each sample call, downloadable as CSV. */
export function ConsentLog() {
  function download() {
    // The byte-order mark makes Excel read UTF-8, so names in Telugu or Hindi show as written.
    const blob = new Blob(["﻿", consentCsv(CONSENT)], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement("a"), {
      href: url,
      download: "consent-log-sample.csv",
    });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000); // after the download has started
  }

  return (
    <Card>
      <CardHeader>
        <div className="grid gap-0.5">
          <CardTitle className="flex items-center gap-2">
            Consent log <SampleBadge />
          </CardTitle>
          <CardDescription>
            The notice each caller heard at the start of the call.
          </CardDescription>
        </div>
        <CardAction>
          <Button variant="outline" size="sm" onClick={download}>
            <DownloadIcon data-icon="inline-start" aria-hidden />
            Export {CONSENT.length} {CONSENT.length === 1 ? "row" : "rows"}{" "}
            (CSV)
          </Button>
        </CardAction>
      </CardHeader>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Caller</TableHead>
            <TableHead>Notice</TableHead>
            <TableHead className="text-right">When</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {CONSENT.map((row) => (
            <TableRow key={row.callId}>
              <TableCell>
                <p className="font-medium">{row.caller}</p>
                <p className="font-mono text-xs text-muted-foreground">
                  {row.phone}
                </p>
              </TableCell>
              <TableCell>{row.notice}</TableCell>
              <TableCell className="text-right text-muted-foreground">
                {row.when}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}
