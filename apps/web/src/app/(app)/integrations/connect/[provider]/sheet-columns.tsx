"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

import { listSheetTabsAction, readSheetHeadersAction } from "./actions";

const TYPES = ["text", "number", "date", "time", "phone", "email"] as const;
type ColumnType = (typeof TYPES)[number];

export type SavedColumns = {
  headerRow: number;
  columns: {
    letter: string;
    header: string;
    description: string;
    type: string;
    required: boolean;
    callerPhone?: boolean;
  }[];
};

type Row = {
  letter: string;
  header: string;
  description: string;
  type: ColumnType;
  required: boolean;
  callerPhone: boolean;
  include: boolean;
};

const asType = (value: string): ColumnType =>
  TYPES.find((type) => type === value) ?? "text";

/**
 * Link -> tab -> columns -> save. Everything here is read by code from the owner's own sheet; the owner edits
 * what the agent fills. The parent saves what `onInput` last reported.
 */
export function SheetColumns({
  integrationId,
  initial,
  onInput,
}: {
  integrationId: string;
  initial: {
    spreadsheetId?: string;
    sheetName?: string;
    columns?: SavedColumns;
    mapping?: Record<string, string>;
  };
  onInput: (value: unknown) => void;
}) {
  const [link, setLink] = useState(
    initial.spreadsheetId
      ? `https://docs.google.com/spreadsheets/d/${initial.spreadsheetId}`
      : "",
  );
  const [tabs, setTabs] = useState<string[]>([]);
  const [tab, setTab] = useState(initial.sheetName ?? "");
  const [headerRow, setHeaderRow] = useState(initial.columns?.headerRow ?? 1);
  const [rows, setRows] = useState<Row[]>(
    (initial.columns?.columns ?? []).map((c) => ({
      ...c,
      type: asType(c.type),
      callerPhone: Boolean(c.callerPhone),
      include: true,
    })),
  );
  const [manual, setManual] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  function report(next: Row[], row = headerRow, sheet = tab) {
    setRows(next);
    onInput({
      spreadsheetId: link,
      sheetName: sheet,
      headerRow: row,
      columns: next
        .filter((r) => r.include && r.header.trim() && r.letter.trim())
        .map((r) => ({
          letter: r.letter,
          header: r.header,
          description: r.description,
          type: r.type,
          required: r.required,
          callerPhone: r.callerPhone,
        })),
    });
  }
  const change = (index: number, patch: Partial<Row>) =>
    report(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  function findTabs() {
    setError(undefined);
    start(async () => {
      const result = await listSheetTabsAction(integrationId, link);
      if ("error" in result) {
        setError(result.error);
        setManual(true);
        return;
      }
      setTabs(result.tabs);
      setTab(result.tabs.includes(tab) ? tab : (result.tabs[0] ?? ""));
    });
  }

  function readColumns() {
    setError(undefined);
    start(async () => {
      const result = await readSheetHeadersAction(
        integrationId,
        link,
        tab,
        headerRow,
      );
      if ("error" in result) {
        setError(result.error);
        setManual(true);
        return;
      }
      report(
        result.headers.map((h) => ({
          ...h,
          required: false,
          include: true,
        })),
        result.headerRow,
        tab,
      );
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {initial.mapping && !initial.columns && (
        <p className="text-sm text-muted-foreground">
          This sheet uses the older fixed lead fields and keeps working. Read
          your own columns below to switch.
        </p>
      )}
      <div className="flex flex-col gap-1">
        <Label htmlFor="sheetLink">Spreadsheet link</Label>
        <div className="flex gap-2">
          <Input
            id="sheetLink"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder="https://docs.google.com/spreadsheets/d/…"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending || !link.trim()}
            onClick={findTabs}
          >
            Find tabs
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Paste the link from your browser. The sheet must be open to the Google
          account you connected.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="sheetTab">Tab</Label>
          {tabs.length ? (
            <NativeSelect
              id="sheetTab"
              value={tab}
              onChange={(event) => setTab(event.target.value)}
            >
              {tabs.map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : (
            <Input
              id="sheetTab"
              value={tab}
              onChange={(event) => setTab(event.target.value)}
              maxLength={300}
            />
          )}
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="headerRow">Header row</Label>
          <Input
            id="headerRow"
            type="number"
            min={1}
            max={1000}
            className="w-24"
            value={headerRow}
            onChange={(event) => setHeaderRow(Number(event.target.value) || 1)}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending || !link.trim() || !tab.trim()}
          onClick={readColumns}
        >
          Read columns
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {manual && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() =>
            report([
              ...rows,
              {
                letter: "",
                header: "",
                description: "",
                type: "text",
                required: false,
                callerPhone: false,
                include: true,
              },
            ])
          }
        >
          Add a column by hand
        </Button>
      )}
      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="p-1 font-medium">Use</th>
                <th className="p-1 font-medium">Column</th>
                <th className="p-1 font-medium">What goes there</th>
                <th className="p-1 font-medium">Type</th>
                <th className="p-1 font-medium">Needed</th>
                <th className="p-1 font-medium">Caller&apos;s phone</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className="border-t align-top">
                  <td className="p-1">
                    <Checkbox
                      aria-label={`Use ${row.header || "this column"}`}
                      checked={row.include}
                      onCheckedChange={(on) =>
                        change(index, { include: on === true })
                      }
                    />
                  </td>
                  <td className="p-1">
                    {manual && !row.header ? (
                      <div className="flex gap-1">
                        <Input
                          aria-label="Column letter"
                          className="w-14"
                          maxLength={3}
                          value={row.letter}
                          onChange={(event) =>
                            change(index, {
                              letter: event.target.value.toUpperCase(),
                            })
                          }
                        />
                        <Input
                          aria-label="Column name"
                          maxLength={80}
                          onChange={(event) =>
                            change(index, {
                              header: event.target.value,
                              description:
                                row.description || event.target.value,
                            })
                          }
                        />
                      </div>
                    ) : (
                      <span>
                        <span className="text-muted-foreground">
                          {row.letter}{" "}
                        </span>
                        {row.header}
                      </span>
                    )}
                  </td>
                  <td className="p-1">
                    <Input
                      aria-label={`What goes in ${row.header || "this column"}`}
                      maxLength={200}
                      value={row.description}
                      onChange={(event) =>
                        change(index, { description: event.target.value })
                      }
                    />
                  </td>
                  <td className="p-1">
                    <NativeSelect
                      aria-label={`Type of ${row.header || "this column"}`}
                      value={row.type}
                      onChange={(event) =>
                        change(index, {
                          type: asType(event.target.value),
                          callerPhone:
                            event.target.value === "phone"
                              ? row.callerPhone
                              : false,
                        })
                      }
                    >
                      {TYPES.map((type) => (
                        <NativeSelectOption key={type} value={type}>
                          {type}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </td>
                  <td className="p-1">
                    <Checkbox
                      aria-label={`${row.header || "This column"} is needed`}
                      checked={row.required}
                      onCheckedChange={(on) =>
                        change(index, { required: on === true })
                      }
                    />
                  </td>
                  <td className="p-1">
                    <Checkbox
                      aria-label={`${row.header || "This column"} is the caller's phone number`}
                      checked={row.callerPhone}
                      disabled={row.type !== "phone"}
                      onCheckedChange={(on) =>
                        report(
                          rows.map((r, i) => ({
                            ...r,
                            callerPhone: i === index && on === true,
                          })),
                        )
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted-foreground">
            The caller&apos;s phone column finds their own row. On a phone call
            the agent never asks for it.
          </p>
        </div>
      )}
    </div>
  );
}
