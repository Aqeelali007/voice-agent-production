"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

import { connectWhatsAppAction } from "./actions";

type Backend = "meta" | "interakt" | "aisensy" | "custom";

const BACKENDS: Record<Backend, { label: string; help: string }> = {
  meta: {
    label: "Meta WhatsApp Business (Cloud API)",
    help: "Use a permanent System User token with the whatsapp_business_messaging permission, and the Phone Number ID from WhatsApp Manager. We check them with Meta before saving.",
  },
  interakt: {
    label: "Interakt",
    help: "Use the API key from Interakt's Developer Settings (not available on the Starter plan). The template name is the template's code name.",
  },
  aisensy: {
    label: "AiSensy",
    help: "Use your AiSensy API key. It needs a Live API campaign: create an API campaign for the approved template, set it to Live, and enter the campaign name below. AiSensy doesn't return a message ID.",
  },
  custom: {
    label: "Custom WhatsApp provider (advanced)",
    help: "For another provider with a JSON HTTPS API. Write the request body once, using {{to}}, {{templateName}}, {{languageCode}}, {{recipientName}}, {{params}} and {{secret}} as whole values. Anything else needs a Custom API connection.",
  },
};

const EXAMPLE_BODY = `{
  "to": "{{to}}",
  "template": "{{templateName}}",
  "language": "{{languageCode}}",
  "values": "{{params}}"
}`;

/** Manager-only WhatsApp setup. The key is sent once and never shown again. */
export function WhatsAppForm({
  saved,
  initial,
  agentId,
}: {
  agentId?: string;
  saved: boolean;
  initial: Record<string, string | number | boolean | null>;
}) {
  const text = (key: string) =>
    typeof initial[key] === "string" ? (initial[key] as string) : undefined;
  const [backend, setBackend] = useState<Backend>(
    (text("backend") as Backend | undefined) ?? "meta",
  );
  const [message, setMessage] = useState<{ error?: string; ok?: string }>();
  const [pending, start] = useTransition();

  function submit(form: FormData) {
    const get = (key: string) => String(form.get(key) ?? "");
    start(async () => {
      const result = await connectWhatsAppAction(
        {
          backend,
          secret: get("secret"),
          templateName: get("templateName"),
          languageCode: get("languageCode"),
          optInAttested: form.get("optInAttested") === "on",
          maxPerHour: get("maxPerHour") || undefined,
          ...(backend === "meta"
            ? { phoneNumberId: get("phoneNumberId") }
            : {}),
          ...(backend === "custom"
            ? {
                customUrl: get("customUrl"),
                customAuth: get("customAuth"),
                customAuthName: get("customAuthName") || undefined,
                customBody: get("customBody"),
                customMessageIdPath: get("customMessageIdPath") || undefined,
              }
            : {}),
        },
        agentId,
      );
      setMessage(
        result.error
          ? { error: result.error }
          : {
              ok: result.attached
                ? "Saved. Added to the agent's draft: approve it to use on calls."
                : "Saved.",
            },
      );
    });
  }

  return (
    <form action={submit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Label htmlFor="backend">WhatsApp provider</Label>
        <NativeSelect
          id="backend"
          value={backend}
          onChange={(event) => setBackend(event.target.value as Backend)}
        >
          {(Object.keys(BACKENDS) as Backend[]).map((value) => (
            <option key={value} value={value}>
              {BACKENDS[value].label}
            </option>
          ))}
        </NativeSelect>
        <p className="text-xs text-muted-foreground">
          {BACKENDS[backend].help}
        </p>
      </div>
      {backend === "meta" && (
        <Field
          name="phoneNumberId"
          label="Phone Number ID"
          initial={text("phoneNumberId")}
        />
      )}
      {backend === "custom" && (
        <>
          <Field
            name="customUrl"
            label="Send address (https only)"
            initial={text("customUrl")}
          />
          <div className="flex flex-col gap-1">
            <Label htmlFor="customAuth">Where the key goes</Label>
            <NativeSelect
              id="customAuth"
              name="customAuth"
              defaultValue={text("customAuth") ?? "bearer"}
            >
              <option value="bearer">Authorization: Bearer header</option>
              <option value="header">A named header</option>
              <option value="body">Inside the body as {"{{secret}}"}</option>
            </NativeSelect>
          </div>
          <Field
            name="customAuthName"
            label="Header name (named header only)"
            initial={text("customAuthName")}
            required={false}
          />
          <div className="flex flex-col gap-1">
            <Label htmlFor="customBody">JSON body</Label>
            <Textarea
              id="customBody"
              name="customBody"
              required
              rows={7}
              className="font-mono text-xs"
              defaultValue={text("customBody") ?? EXAMPLE_BODY}
            />
          </div>
          <Field
            name="customMessageIdPath"
            label="Message ID in the answer (optional)"
            initial={text("customMessageIdPath")}
            required={false}
          />
        </>
      )}
      <div className="flex flex-col gap-1">
        <Label htmlFor="secret">
          {backend === "meta" ? "Access token" : "API key"}
        </Label>
        <Input
          id="secret"
          name="secret"
          type="password"
          required
          maxLength={4000}
          autoComplete="new-password"
          placeholder={saved ? "Saved. Enter a new one to replace it." : ""}
        />
      </div>
      <Field
        name="templateName"
        label={backend === "aisensy" ? "API campaign name" : "Template name"}
        initial={text("templateName")}
      />
      <Field
        name="languageCode"
        label="Template language code"
        initial={text("languageCode")}
      />
      <div className="flex flex-col gap-1">
        <Label htmlFor="maxPerHour">Messages per hour, at most</Label>
        <Input
          id="maxPerHour"
          name="maxPerHour"
          type="number"
          min={1}
          max={1000}
          defaultValue={
            typeof initial.maxPerHour === "number" ? initial.maxPerHour : 100
          }
        />
      </div>
      <label className="flex items-start gap-2 text-sm leading-5">
        <input
          type="checkbox"
          name="optInAttested"
          required
          defaultChecked={initial.optInAttested === true}
          className="mt-0.5"
        />
        <span>
          Everyone this AI employee messages has agreed to receive WhatsApp
          messages from my business. Messages are accepted by the provider; that
          doesn&apos;t mean they were delivered.
        </span>
      </label>
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>
          {pending
            ? "Saving…"
            : saved
              ? "Replace connection"
              : "Connect WhatsApp"}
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

function Field({
  name,
  label,
  initial,
  required = true,
}: {
  name: string;
  label: string;
  initial?: string;
  required?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        required={required}
        defaultValue={initial}
        autoComplete="off"
      />
    </div>
  );
}
