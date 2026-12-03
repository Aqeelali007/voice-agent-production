import {
  type Answer,
  answerIn,
  answerProblem,
  type Creation,
  type CreationStore,
  isAnswered,
  problemIn,
  saveStatus,
} from "@/app/(app)/agents/new/creation-store";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { LONGEST_ANSWER } from "@/lib/creation";
import { cn } from "@/lib/utils";
import type { CreationState } from "@/server/creation/creation";

/** Step two: one question at a time. */
export function QuestionStep({
  creation,
  state,
  server: { position, questions },
}: {
  creation: CreationStore;
  state: Creation;
  server: Extract<CreationState, { stage: "questions" }>;
}) {
  const asked = questions[position - 1]!;
  const answer = answerIn(state, asked.id);
  const busy = state.acting !== null;
  const hasOptions = asked.options.length > 0;
  const change = (changes: Partial<Answer>, now?: boolean) =>
    creation.edit(
      `answer:${asked.id}`,
      { ...answer, skipped: false, ...changes },
      now,
    );
  const choose = (option: string, checked: boolean) =>
    change(
      {
        options: !asked.multiple
          ? [option]
          : checked
            ? [...answer.options, option]
            : answer.options.filter((o) => o !== option),
      },
      true,
    );
  const status = saveStatus(state);

  return (
    <Card key={asked.id} className="min-w-0">
      <CardHeader>
        <p id="question-progress" className="text-muted-foreground">
          Question {position} of {questions.length}
        </p>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-5">
        <fieldset className="grid min-w-0 gap-3" disabled={busy}>
          <legend className="mb-3 w-full min-w-0">
            <h2
              id="creation-step"
              tabIndex={-1}
              aria-describedby="question-progress"
              className="text-lg wrap-break-word outline-none"
            >
              {asked.question}
            </h2>
          </legend>
          {answer.skipped && (
            <p role="note" className="rounded-lg border bg-muted px-3 py-2">
              You skipped this question. You can still answer it.
            </p>
          )}
          {hasOptions && (
            <>
              <p className="text-muted-foreground">
                {asked.multiple
                  ? "Choose all that apply, write your own answer, or both."
                  : "Choose one, write your own answer, or both."}
              </p>
              <div className="grid min-w-0 gap-2 sm:grid-cols-2">
                {asked.options.map((option) => (
                  <label
                    key={option}
                    className="flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border p-3 hover:bg-muted has-checked:border-primary has-checked:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
                  >
                    <input
                      type={asked.multiple ? "checkbox" : "radio"}
                      name={`answer-${asked.id}`}
                      className="mt-0.5 accent-primary"
                      value={option}
                      checked={answer.options.includes(option)}
                      onChange={(e) => choose(option, e.target.checked)}
                    />
                    <span className="min-w-0 wrap-break-word">{option}</span>
                  </label>
                ))}
              </div>
              {!asked.multiple && answer.options.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-fit"
                  onClick={(e) => {
                    // This button goes once it's used, so focus moves to the first option.
                    e.currentTarget
                      .closest("fieldset")
                      ?.querySelector("input")
                      ?.focus();
                    change({ options: [] }, true);
                  }}
                >
                  Clear choice
                </Button>
              )}
            </>
          )}
          <FormField
            id="answer-text"
            label={hasOptions ? "Your own answer" : "Your answer"}
            description={`Up to ${LONGEST_ANSWER.toLocaleString("en-IN")} characters.`}
            error={answerProblem(answer) ?? undefined}
          >
            {(control) => (
              <Textarea
                {...control}
                rows={3}
                className="min-w-0 wrap-break-word"
                value={answer.text}
                onChange={(e) => change({ text: e.target.value })}
              />
            )}
          </FormField>
        </fieldset>

        {problemIn(state) && (
          <p role="alert" className="wrap-break-word text-destructive">
            {problemIn(state)}
          </p>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-2 border-t pt-4">
          <Button variant="outline" disabled={busy} onClick={creation.back}>
            Previous
          </Button>
          <p
            role="status"
            className={cn(
              "min-w-0 flex-1 wrap-break-word",
              state.saveError ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {status === "Saved" && !answer.skipped && !isAnswered(answer)
              ? ""
              : status}
          </p>
          <Button variant="ghost" disabled={busy} onClick={creation.skip}>
            Skip
          </Button>
          <Button
            disabled={busy || !isAnswered(answer)}
            onClick={creation.next}
          >
            {position === questions.length ? "Review Agent" : "Next"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
