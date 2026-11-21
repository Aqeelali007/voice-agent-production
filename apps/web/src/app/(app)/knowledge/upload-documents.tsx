"use client";

import { UploadIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";

type Outcome = { name: string; message: string; ok: boolean };

const ACCEPT = ".pdf,.png,.jpg,.jpeg,.txt,.csv,.docx,.xlsx";

/** Uploads chosen files one at a time (each request stays under the size limit) and reports each. */
export function UploadDocuments() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const results: Outcome[] = [];
    for (const file of Array.from(files)) {
      setBusy(file.name);
      const body = new FormData();
      body.append("file", file);
      try {
        const response = await fetch("/api/documents", {
          method: "POST",
          body,
        });
        const json = await response.json().catch(() => ({}));
        results.push(
          response.ok
            ? {
                name: file.name,
                ok: true,
                message: json.duplicate ? "Already uploaded" : "Uploaded",
              }
            : {
                name: file.name,
                ok: false,
                message: json.error?.message ?? "Upload failed.",
              },
        );
      } catch {
        results.push({
          name: file.name,
          ok: false,
          message: "Couldn't reach the server.",
        });
      }
    }
    setBusy(null);
    setOutcomes(results);
    if (input.current) input.current.value = "";
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-dashed bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => input.current?.click()} disabled={busy !== null}>
          <UploadIcon aria-hidden />
          {busy ? `Uploading ${busy}…` : "Upload documents"}
        </Button>
        <p className="text-muted-foreground">
          PDF, PNG, JPG, TXT, CSV, DOCX or XLSX, up to 20 MB each. Scanned pages
          are read too.
        </p>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-label="Documents to upload"
        onChange={(e) => upload(e.target.files)}
      />
      {outcomes.length > 0 && (
        <ul aria-live="polite" className="flex flex-col gap-1">
          {outcomes.map((o, i) => (
            <li
              key={i}
              className={o.ok ? "text-muted-foreground" : "text-destructive"}
            >
              {o.name}: {o.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
