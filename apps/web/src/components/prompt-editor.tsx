import { FormField } from "@/components/form-field";
import { Textarea } from "@/components/ui/textarea";
import { LONGEST_PROMPT, promptProblem } from "@/lib/creation";
import { cn } from "@/lib/utils";

const count = (n: number) => n.toLocaleString("en-IN");

/** The agent's whole prompt in one text box, when it's made and in Training. Its buttons are the children. */
export function PromptEditor({
  value,
  onChange,
  disabled,
  status,
  failed = false,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  status: string;
  failed?: boolean; // the status says what went wrong
  children: React.ReactNode;
}) {
  const problem = promptProblem(value);
  return (
    <div className="grid min-w-0 gap-4">
      <FormField
        id="agent-prompt"
        label="Agent prompt"
        description={`${count(value.trim().length)} of ${count(LONGEST_PROMPT)} characters`}
        error={problem ?? undefined}
      >
        {(control) => (
          <Textarea
            {...control}
            className="max-h-[70vh] min-h-96 min-w-0 wrap-break-word"
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </FormField>
      <div className="flex min-w-0 flex-wrap items-center gap-3 border-t pt-4">
        {children}
        <p
          role="status"
          className={cn(
            "min-w-0 flex-1 wrap-break-word",
            failed || problem ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {problem ? "Can't be saved yet" : status}
        </p>
      </div>
    </div>
  );
}
