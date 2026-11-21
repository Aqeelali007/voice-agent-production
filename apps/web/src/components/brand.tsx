import { AudioWaveformIcon } from "lucide-react";

/** The product mark and name. */
export function Brand() {
  return (
    <span className="flex items-center gap-2 font-semibold">
      <AudioWaveformIcon className="size-4 text-primary" aria-hidden />
      Voice agents
    </span>
  );
}
