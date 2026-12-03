"use client";

import { startTransition, useActionState, useEffect, useRef } from "react";

import {
  addPhoneNumberAction,
  buyNumberAction,
  connectVobizAction,
  findNumbersAction,
  type NumberSearch,
  type PhoneLineState,
  startNumberSetupAction,
} from "@/app/(app)/settings/actions";
import { ButtonLink } from "@/components/button-link";
import { ConfirmButton } from "@/components/confirm-button";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPaise } from "@/lib/credits";

/** Saving status for screen readers and eyes alike. */
function Status({
  state,
  pending,
}: {
  state: PhoneLineState;
  pending: boolean;
}) {
  return (
    <p role="status" className={state.error ? "text-destructive" : ""}>
      {state.error ?? (state.saved && !pending ? "Saved." : "")}
    </p>
  );
}

/** The Vobiz Auth ID and Auth Token. The token is write-only: the page only ever says whether one is saved. */
export function VobizAccountForm({ authId }: { authId: string | null }) {
  const [state, save, pending] = useActionState(connectVobizAction, {});
  const token = useRef<HTMLInputElement>(null);
  return (
    <form
      // Not action={save}: React resets a form after its action, which would empty the Auth ID too.
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        startTransition(() => save(form));
        if (token.current) token.current.value = "";
      }}
      className="grid max-w-md gap-3"
    >
      <FormField id="vobiz-auth-id" label="Auth ID">
        {(control) => (
          <Input
            {...control}
            name="authId"
            defaultValue={authId ?? ""}
            autoComplete="off"
            spellCheck={false}
            required
          />
        )}
      </FormField>
      <FormField
        id="vobiz-auth-token"
        label="Auth Token"
        description={
          authId
            ? "Saved and encrypted. Leave empty to keep it, or paste a new one to replace it."
            : "From the Vobiz console. It's encrypted and never shown again."
        }
      >
        {(control) => (
          <Input
            {...control}
            ref={token}
            name="authToken"
            type="password"
            autoComplete="new-password"
            placeholder={authId ? "Saved" : ""}
            required={!authId}
          />
        )}
      </FormField>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" className="w-fit" disabled={pending}>
          {pending ? "Saving…" : authId ? "Save changes" : "Connect"}
        </Button>
        <Status state={state} pending={pending} />
      </div>
    </form>
  );
}

/** Adds one of the account's numbers, in E.164. */
export function AddNumberForm() {
  const [state, add, pending] = useActionState(addPhoneNumberAction, {});
  return (
    <form
      // Not action={add}: a reset would empty a number that needs fixing.
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        startTransition(() => add(form));
      }}
      className="grid max-w-md gap-3"
    >
      <FormField
        id="phone-number"
        label="Add a number"
        description="With its country code, as Vobiz shows it, e.g. +91 80 4812 3456."
        error={state.error}
      >
        {(control) => (
          <Input
            {...control}
            name="number"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            required
          />
        )}
      </FormField>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          variant="outline"
          className="w-fit"
          disabled={pending}
        >
          {pending ? "Adding…" : "Add number"}
        </Button>
        <p role="status">{state.saved && !pending ? "Added." : ""}</p>
      </div>
    </form>
  );
}

/** "Get a number" / "Continue verification": goes on to Vobiz's verification page. */
export function StartNumberSetup({
  label,
  disabled = false,
}: {
  label: string;
  disabled?: boolean;
}) {
  const [state, start, pending] = useActionState(
    () => startNumberSetupAction(),
    {},
  );
  return (
    <form action={start} className="flex flex-wrap items-center gap-3">
      <Button type="submit" className="w-fit" disabled={disabled || pending}>
        {pending ? "Opening Vobiz…" : label}
      </Button>
      <p role="status" className="text-destructive">
        {state.error ?? ""}
      </p>
    </form>
  );
}

/** The digits typed; empty: no filter. */
type NumberFilter = { search: string };
const NO_FILTER: NumberFilter = { search: "" };

const filterOf = (form: HTMLFormElement): NumberFilter => ({
  search: String(new FormData(form).get("search") ?? "").trim(),
});

/**
 * The numbers listed so far: `page` 0 until the first page arrives; `filter` is what they were found with; `added`
 * how many new ones the last page brought (a page may hold none still free).
 */
export type NumberList = {
  numbers: Extract<NumberSearch, { numbers: unknown }>["numbers"];
  more: boolean;
  page: number;
  added: number;
  filter: NumberFilter;
  error?: string;
};
const NOT_LOADED: NumberList = {
  numbers: [],
  more: false,
  page: 0,
  added: 0,
  filter: NO_FILTER,
};

/** The list after one page arrives: a first page replaces it, a later one appends (minus repeats, as rentals shift pages). */
export function withPage(
  list: NumberList,
  filter: NumberFilter,
  page: number,
  found: NumberSearch,
): NumberList {
  const kept = page > 1 ? list.numbers : [];
  if ("error" in found)
    return page > 1
      ? { ...list, error: found.error }
      : { ...NOT_LOADED, filter, error: found.error };
  const seen = new Set(kept.map((n) => n.e164));
  const fresh = found.numbers.filter((n) => !seen.has(n.e164));
  return {
    numbers: [...kept, ...fresh],
    more: found.more,
    page,
    added: fresh.length,
    filter,
  };
}

/**
 * Browses the numbers we have in stock, optionally filtered by digits, and rents one at the one monthly price (the
 * server's: `monthlyPaise` is what's shown, and caps what can be charged).
 */
export function NumberPicker({
  balancePaise,
  monthlyPaise,
}: {
  balancePaise: number;
  monthlyPaise: number;
}) {
  const [list, load, pending] = useActionState(
    async (
      list: NumberList,
      { filter, page }: { filter: NumberFilter; page: number },
    ) =>
      withPage(
        list,
        filter,
        page,
        await findNumbersAction(filter.search, page),
      ),
    NOT_LOADED,
  );
  const browse = (filter: NumberFilter, page = 1) =>
    startTransition(() => load({ filter, page }));
  useEffect(
    () => startTransition(() => load({ filter: NO_FILTER, page: 1 })),
    [load],
  ); // the whole stock, on open
  const count = list.numbers.length;
  const price = formatPaise(monthlyPaise);
  const short = monthlyPaise > balancePaise;
  const status =
    pending || (!list.page && !list.error)
      ? "Loading numbers…"
      : list.error
        ? "" // shown on the filter instead
        : list.more && !list.added
          ? `No new numbers on this page${count ? ` (showing ${count} so far)` : ""}. Show more to look further.`
          : count > 0
            ? `Showing ${count} number${count === 1 ? "" : "s"}, ${price} a month each.`
            : list.filter.search
              ? "No numbers match. Try other digits."
              : "No numbers are available right now. Check back later.";
  return (
    <div className="grid gap-3">
      <form
        onSubmit={(e) => {
          e.preventDefault(); // keep the digits typed
          browse(filterOf(e.currentTarget));
        }}
        className="grid max-w-md gap-3"
      >
        <FormField
          id="number-search"
          label="Filter by digits"
          description={`Optional: digits the number should contain, e.g. 80 for Bengaluru. Every number is ${price} a month, no setup fee. Your balance: ${formatPaise(balancePaise)}.`}
          error={list.error}
        >
          {(control) => (
            <Input
              {...control}
              name="search"
              inputMode="numeric"
              autoComplete="off"
              maxLength={15}
              onChange={(e) => {
                // Clearing the digits goes back to browsing everything.
                if (!e.target.value && list.filter.search) browse(NO_FILTER);
              }}
            />
          )}
        </FormField>
        <Button
          type="submit"
          variant="outline"
          className="w-fit"
          disabled={pending}
        >
          Filter
        </Button>
      </form>
      <p role="status" className="text-muted-foreground">
        {status}
      </p>
      {count > 0 && (
        <ul className="grid divide-y rounded-lg border">
          {list.numbers.map((n) => (
            <li
              key={n.e164}
              className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
            >
              <div className="grid min-w-0 gap-0.5">
                <span id={`sale-${n.e164}`} className="font-mono">
                  {n.e164}
                </span>
                <span className="text-xs text-muted-foreground">
                  {price}/month, in credits
                </span>
              </div>
              {short ? (
                <ButtonLink href="/billing/add" variant="outline" size="sm">
                  Add credits to get it
                </ButtonLink>
              ) : (
                <ConfirmButton
                  label="Get this number"
                  variant="default"
                  warning={`${price} comes off your credits now for the first month, then ${price} each month. If your credits can't cover a month on its renewal date, the number stops working and is no longer yours.`}
                  confirmLabel={`Get ${n.e164}`}
                  pendingLabel="Setting up…"
                  describedBy={`sale-${n.e164}`}
                  action={() => buyNumberAction(n.e164, monthlyPaise)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {list.more && (
        <Button
          type="button"
          variant="outline"
          className="w-fit"
          disabled={pending}
          onClick={() => browse(list.filter, list.page + 1)}
        >
          {pending ? "Loading…" : "Show more numbers"}
        </Button>
      )}
    </div>
  );
}
