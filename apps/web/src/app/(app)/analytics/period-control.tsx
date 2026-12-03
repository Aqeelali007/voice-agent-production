"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

import { SegmentedControl } from "@/components/ui/segmented-control";

const OPTIONS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
] as const;

/** The period as a pill of choices; picking one keeps the other filters in the URL. */
export function PeriodControl({ days }: { days: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  return (
    <SegmentedControl
      aria-label="Period"
      aria-busy={pending}
      options={OPTIONS}
      value={String(days) as (typeof OPTIONS)[number]["value"]}
      onValueChange={(value) => {
        const next = new URLSearchParams(searchParams);
        next.set("days", value);
        startTransition(() =>
          router.push(`${pathname}?${next}`, { scroll: false }),
        );
      }}
    />
  );
}
