"use client";

import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SAMPLE_DEVELOPERS } from "@/lib/sample/data";

// A sample key that can't be mistaken for a real one, and the placeholder base URL.
const SAMPLE_KEY = "sk_sample_••••••••";
const ENDPOINT = `${SAMPLE_DEVELOPERS.baseUrl}/calls`;

const SNIPPETS = {
  curl: `curl ${ENDPOINT} \\
  -H "Authorization: Bearer ${SAMPLE_KEY}" \\
  -H "Content-Type: application/json" \\
  -d '{"employee": "EMPLOYEE_ID", "to": "+91XXXXXXXXXX"}'`,
  node: `const response = await fetch("${ENDPOINT}", {
  method: "POST",
  headers: {
    Authorization: "Bearer ${SAMPLE_KEY}",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ employee: "EMPLOYEE_ID", to: "+91XXXXXXXXXX" }),
});
console.log(await response.json());`,
  python: `import requests

response = requests.post(
    "${ENDPOINT}",
    headers={"Authorization": "Bearer ${SAMPLE_KEY}"},
    json={"employee": "EMPLOYEE_ID", "to": "+91XXXXXXXXXX"},
)
print(response.json())`,
};
type Language = keyof typeof SNIPPETS;

const LANGUAGES = [
  { value: "curl", label: "cURL" },
  { value: "node", label: "Node" },
  { value: "python", label: "Python" },
] as const;

/** Copies `text`; says "Copied" for a moment, or that copying didn't work. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2000);
  }
  return (
    <Button variant="outline" size="sm" onClick={copy} aria-label={label}>
      {state === "copied" ? (
        <CheckIcon aria-hidden />
      ) : (
        <CopyIcon aria-hidden />
      )}
      <span aria-live="polite">
        {state === "copied"
          ? "Copied"
          : state === "failed"
            ? "Couldn't copy"
            : "Copy"}
      </span>
    </Button>
  );
}

/** The first request in three languages, on a dark code panel. */
export function Quickstart() {
  const [language, setLanguage] = useState<Language>("curl");
  return (
    <div className="dark overflow-hidden rounded-xl border bg-background text-foreground">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className="text-sm font-medium">Quickstart</span>
        <SegmentedControl
          aria-label="Code language"
          className="ml-auto"
          options={LANGUAGES}
          value={language}
          onValueChange={setLanguage}
        />
        <CopyButton text={SNIPPETS[language]} label="Copy code" />
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed">
        <code>{SNIPPETS[language]}</code>
      </pre>
    </div>
  );
}
