"use client";

import { useState, useTransition } from "react";

import { saveIntegrationAction } from "@/app/(app)/integrations/actions";
import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { IntegrationAuth, IntegrationMethod } from "@/db/schema";

const METHODS: Record<IntegrationMethod, string> = {
  GET: "GET · looks something up",
  POST: "POST · sends or creates something",
};
const AUTH: Record<IntegrationAuth, string> = {
  none: "No sign-in",
  bearer: "Bearer token",
  header: "API key in a header",
};

export type IntegrationValues = {
  name: string;
  method: IntegrationMethod;
  url: string;
  auth: IntegrationAuth;
  authHeader: string;
};

/** Adds an integration (no id) or edits one. The secret is write-only: the page never gets it back. */
export function IntegrationForm({
  id,
  values,
  hasSecret = false,
}: {
  id: string | null;
  values?: IntegrationValues;
  hasSecret?: boolean;
}) {
  const [form, setForm] = useState<IntegrationValues>(
    values ?? {
      name: "",
      method: "GET",
      url: "",
      auth: "none",
      authHeader: "",
    },
  );
  const [secret, setSecret] = useState("");
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [saving, startSaving] = useTransition();
  const change = (part: Partial<IntegrationValues>) => {
    setForm((current) => ({ ...current, ...part }));
    setMessage(undefined);
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    startSaving(async () => {
      const result = await saveIntegrationAction(id, {
        ...form,
        authHeader: form.auth === "header" ? form.authHeader : undefined,
        secret,
      });
      if (result.error) setMessage({ text: result.error, error: true });
      else {
        setSecret("");
        setMessage({ text: "Saved" });
      }
    });
  };

  const secretLabel = form.auth === "bearer" ? "Token" : "API key";
  return (
    <form onSubmit={save} className="flex min-w-0 flex-col gap-5">
      <FormField
        id="name"
        label="Name"
        description="What it is, like “Order status”."
      >
        {(control) => (
          <Input
            {...control}
            value={form.name}
            onChange={(e) => change({ name: e.target.value })}
            required
            maxLength={80}
          />
        )}
      </FormField>
      <FormField
        id="method"
        label="Method"
        description="Choose GET only for looking things up; anything that changes data must be POST."
      >
        {(control) => (
          <OptionsSelect
            {...control}
            options={METHODS}
            value={form.method}
            onChange={(method) => change({ method })}
          />
        )}
      </FormField>
      <FormField
        id="url"
        label="Address (URL)"
        description="The tool's input is sent as query parameters (GET) or as JSON (POST)."
      >
        {(control) => (
          <Input
            {...control}
            type="url"
            inputMode="url"
            placeholder="https://api.example.com/orders/status"
            value={form.url}
            onChange={(e) => change({ url: e.target.value })}
            required
          />
        )}
      </FormField>
      <FormField id="auth" label="Sign-in">
        {(control) => (
          <OptionsSelect
            {...control}
            options={AUTH}
            value={form.auth}
            onChange={(auth) => change({ auth })}
          />
        )}
      </FormField>
      {form.auth === "header" && (
        <FormField id="auth-header" label="Header name">
          {(control) => (
            <Input
              {...control}
              placeholder="X-API-Key"
              value={form.authHeader}
              onChange={(e) => change({ authHeader: e.target.value })}
              required
            />
          )}
        </FormField>
      )}
      {form.auth !== "none" && (
        <FormField
          id="secret"
          label={secretLabel}
          description={
            hasSecret
              ? `A ${secretLabel.toLowerCase()} is saved, encrypted. Leave this empty to keep it.`
              : "Saved encrypted. It's never shown again, sent to the browser, or given to the AI."
          }
        >
          {(control) => (
            <Input
              {...control}
              type="password"
              autoComplete="off"
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value);
                setMessage(undefined);
              }}
              required={!hasSecret}
            />
          )}
        </FormField>
      )}
      {/* the save row bleeds to the edges of its SettingsCard (p-4) as the card's footer strip */}
      <div className="-mx-4 -mb-4 flex flex-wrap items-center gap-3 border-t bg-muted/20 px-4 py-3">
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : id ? "Save" : "Add integration"}
        </Button>
        <p
          role="status"
          className={
            message?.error ? "text-destructive" : "text-muted-foreground"
          }
        >
          {message?.text}
        </p>
      </div>
    </form>
  );
}
