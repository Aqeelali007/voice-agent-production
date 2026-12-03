"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";

import {
  ZOHO_REGION_ENDPOINTS,
  type ZohoRegion,
} from "@/server/integrations/providers/zoho-regions";

import { saveOAuthClientAction } from "./actions";

// Record<ZohoRegion, …> makes a missing label a type error; the keys come from the server allowlist.
const REGION_LABELS: Record<ZohoRegion, string> = {
  us: "United States (zoho.com)",
  eu: "Europe (zoho.eu)",
  in: "India (zoho.in)",
  au: "Australia (zoho.com.au)",
  jp: "Japan (zoho.jp)",
  ca: "Canada (zohocloud.ca)",
  sa: "Saudi Arabia (zoho.sa)",
  cn: "China (zoho.com.cn)",
};

/** First step: the business's own OAuth app. The saved secret is never shown; leaving it blank isn't allowed, so replacing is explicit. */
export function ClientForm({
  provider,
  saved,
  region,
}: {
  provider: "zoho_crm";
  saved: boolean;
  region?: string;
}) {
  const [message, setMessage] = useState<{ error?: string; ok?: string }>();
  const [pending, start] = useTransition();

  function submit(form: FormData) {
    const text = (key: string) => String(form.get(key) ?? "");
    start(async () => {
      const result = await saveOAuthClientAction(provider, {
        clientId: text("clientId"),
        clientSecret: text("clientSecret"),
        region: text("region") || undefined,
      });
      setMessage(result.error ? { error: result.error } : { ok: "Saved." });
    });
  }

  return (
    <form action={submit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Label htmlFor="clientId">Client ID</Label>
        <Input
          id="clientId"
          name="clientId"
          required
          maxLength={500}
          autoComplete="off"
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="clientSecret">Client secret</Label>
        <Input
          id="clientSecret"
          name="clientSecret"
          type="password"
          required
          maxLength={2000}
          autoComplete="new-password"
          placeholder={saved ? "Saved. Enter a new one to replace it." : ""}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="region">Zoho data centre</Label>
        <NativeSelect
          id="region"
          name="region"
          required
          defaultValue={region ?? ""}
        >
          <option value="" disabled>
            Choose where your Zoho account lives
          </option>
          {(Object.keys(ZOHO_REGION_ENDPOINTS) as ZohoRegion[]).map((value) => (
            <option key={value} value={value}>
              {REGION_LABELS[value]}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>
          {pending
            ? "Saving…"
            : saved
              ? "Replace credentials"
              : "Save credentials"}
        </Button>
        {message?.error && (
          <p role="alert" className="text-sm text-destructive">
            {message.error}
          </p>
        )}
        {message?.ok && (
          <p role="status" className="text-sm text-muted-foreground">
            {message.ok}
          </p>
        )}
      </div>
    </form>
  );
}
