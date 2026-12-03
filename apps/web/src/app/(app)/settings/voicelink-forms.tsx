"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, useTransition } from "react";

import {
  browseVoicelinkAction,
  buyVoicelinkAction,
  checkVoicelinkKycAction,
  citiesAction,
  kycAadhaarAction,
  kycDetailsAction,
  kycFinalAction,
  kycGstAction,
  kycPanAction,
  pickVoicelinkAction,
  refreshVoicelinkNumbersAction,
  statesAction,
  type VoicelinkState,
} from "@/app/(app)/settings/voicelink-actions";
import { ButtonLink } from "@/components/button-link";
import { ConfirmButton } from "@/components/confirm-button";
import { FormField } from "@/components/form-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { formatPaise } from "@/lib/credits";

type Did = {
  id: string;
  number: string;
  typeLabel: string;
  paise: number;
  inStock?: true;
};

const Message = ({ state }: { state: VoicelinkState }) => (
  <p
    role="status"
    className={state.error ? "text-destructive" : "text-muted-foreground"}
  >
    {state.error ?? state.notice ?? ""}
  </p>
);

/** Picks a number: locked (reserved) at VoiceLink; nothing is charged until KYC is verified. */
function PickButton({ did }: { did: Did }) {
  const [state, pick, pending] = useActionState(
    () => pickVoicelinkAction(did.id),
    {},
  );
  return (
    <form action={pick} className="flex flex-wrap items-center gap-2">
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? "Reserving…" : "Pick this number"}
      </Button>
      <Message state={state} />
    </form>
  );
}

const NumberRow = ({ did }: { did: Did }) => (
  <li className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
    <div className="grid min-w-0 gap-0.5">
      <span className="flex items-center gap-2 font-mono">
        {did.number}
        {did.inStock && <Badge variant="success">In stock</Badge>}
      </span>
      <span className="text-xs text-muted-foreground">
        {did.typeLabel ? `${did.typeLabel}, ` : ""}
        {formatPaise(did.paise)}/month, in credits
      </span>
    </div>
    <PickButton did={did} />
  </li>
);

type List = {
  numbers: Did[];
  more: boolean;
  types: { id: string; name: string }[];
  page: number;
  error?: string;
};

/** All of VoiceLink's purchasable numbers: filter by type and digits, page through, our price on each. */
export function VoicelinkPicker() {
  const [list, setList] = useState<List>({
    numbers: [],
    more: false,
    types: [],
    page: 0,
  });
  const [type, setType] = useState("");
  const [search, setSearch] = useState("");
  const [pending, start] = useTransition();
  const load = (t: string, q: string, page: number) =>
    start(async () => {
      const r = await browseVoicelinkAction(t, q, page);
      setList((old) =>
        "error" in r
          ? { ...old, error: r.error }
          : {
              ...r,
              page,
              numbers:
                page > 1
                  ? [
                      ...old.numbers,
                      ...r.numbers.filter(
                        (n) => !old.numbers.some((o) => o.id === n.id),
                      ),
                    ]
                  : r.numbers,
            },
      );
    });
  useEffect(() => load("", "", 1), []);
  return (
    <div className="grid gap-3">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          load(type, search, 1);
        }}
        className="flex flex-wrap items-end gap-3"
      >
        <FormField id="vl-type" label="Type">
          {(c) => (
            <NativeSelect
              {...c}
              value={type}
              onChange={(e) => setType(e.target.value)}
            >
              {list.types.length === 0 && <option value="">All</option>}
              {list.types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField id="vl-search" label="Digits" error={list.error}>
          {(c) => (
            <Input
              {...c}
              inputMode="numeric"
              autoComplete="off"
              maxLength={15}
              value={search}
              onChange={(e) => setSearch(e.target.value.replace(/\D/g, ""))}
            />
          )}
        </FormField>
        <Button type="submit" variant="outline" disabled={pending}>
          Search
        </Button>
      </form>
      <p role="status" className="text-muted-foreground">
        {pending
          ? "Loading numbers…"
          : list.page && !list.numbers.length && !list.error
            ? "No numbers match. Try other digits or another type."
            : ""}
      </p>
      {list.numbers.length > 0 && (
        <ul className="grid divide-y rounded-lg border">
          {list.numbers.map((n) => (
            <NumberRow key={n.id} did={n} />
          ))}
        </ul>
      )}
      {list.more && (
        <Button
          type="button"
          variant="outline"
          className="w-fit"
          disabled={pending}
          onClick={() => load(type, search, list.page + 1)}
        >
          Show more numbers
        </Button>
      )}
    </div>
  );
}

/** Charges the first month and buys the picked number (only offered once KYC is verified). */
export function BuyVoicelink({
  number,
  paise,
  balancePaise,
}: {
  number: string;
  paise: number;
  balancePaise: number;
}) {
  const [similar, setSimilar] = useState<Did[]>([]);
  const price = formatPaise(paise);
  if (paise > balancePaise)
    return (
      <ButtonLink href="/billing/add" variant="outline" size="sm">
        Add credits to get it
      </ButtonLink>
    );
  return (
    <div className="grid gap-3">
      <ConfirmButton
        label={`Get ${number}`}
        variant="default"
        warning={`${price} comes off your credits now for the first month, then ${price} each month. If your credits can't cover a month on its renewal date, you lose the number.`}
        confirmLabel={`Get ${number}`}
        pendingLabel="Buying…"
        action={async () => {
          const r = await buyVoicelinkAction(paise);
          setSimilar(r.similar ?? []);
          return { error: r.error };
        }}
      />
      {similar.length > 0 && (
        <div className="grid gap-2">
          <p className="text-muted-foreground">
            Similar numbers you can pick instead:
          </p>
          <ul className="grid divide-y rounded-lg border">
            {similar.map((n) => (
              <NumberRow key={n.id} did={n} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Re-reads the KYC status from VoiceLink. */
export function CheckNow() {
  const [state, check, pending] = useActionState(
    () => checkVoicelinkKycAction(),
    {},
  );
  return (
    <form action={check} className="flex flex-wrap items-center gap-3">
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        {pending ? "Checking…" : "Check now"}
      </Button>
      <Message state={state} />
    </form>
  );
}

export function RefreshNumbers({
  label = "Refresh numbers",
  describedBy,
}: {
  label?: string;
  describedBy?: string;
}) {
  const [state, run, pending] = useActionState(
    () => refreshVoicelinkNumbersAction(),
    {},
  );
  return (
    <form action={run} className="flex flex-wrap items-center gap-3">
      <Button
        type="submit"
        variant="outline"
        size="sm"
        aria-describedby={describedBy}
        disabled={pending}
      >
        {pending ? "Checking VoiceLink…" : label}
      </Button>
      <Message state={state} />
    </form>
  );
}

function StepForm({
  title,
  action,
  label,
  children,
}: {
  title: string;
  action: (s: VoicelinkState, f: FormData) => Promise<VoicelinkState>;
  label: string;
  children: React.ReactNode;
}) {
  const [state, run, pending] = useActionState(action, {});
  return (
    <form
      action={run}
      autoComplete="off"
      className="grid max-w-md gap-3 rounded-lg border p-4"
    >
      <h3 className="font-medium">{title}</h3>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" className="w-fit" disabled={pending}>
          {pending ? "Sending to VoiceLink…" : label}
        </Button>
        <Message state={state} />
      </div>
    </form>
  );
}

const Text = ({
  id,
  label,
  name,
  ...rest
}: { id: string; label: string; name: string } & Partial<
  React.ComponentProps<typeof Input>
>) => (
  <FormField id={id} label={label}>
    {(c) => <Input {...c} name={name} {...rest} />}
  </FormField>
);

/** A KYC document, sent through our server to VoiceLink (never stored here). */
function DocumentUpload({
  type,
  label,
}: {
  type: "pan" | "aadhaar" | "gst" | "user_photo";
  label: string;
}) {
  const selfie = type === "user_photo";
  const router = useRouter();
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const [pending, start] = useTransition();
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        form.set("type", type);
        start(async () => {
          const res = await fetch("/api/telephony/voicelink/kyc-document", {
            method: "POST",
            body: form,
          }).catch(() => undefined);
          const body = (await res?.json().catch(() => undefined)) as
            { error?: string } | undefined;
          if (res?.ok) router.refresh(); // a document can unlock the next step
          setMessage(
            res?.ok
              ? { text: "Uploaded.", error: false }
              : {
                  text: body?.error ?? "The upload failed. Try again.",
                  error: true,
                },
          );
        });
      }}
    >
      <FormField
        id={`vl-doc-${type}`}
        label={label}
        description={
          selfie
            ? "Take it now with your camera, facing the camera."
            : "JPG, PNG or PDF, up to 10 MB."
        }
      >
        {(c) => (
          <Input
            {...c}
            type="file"
            name="document"
            accept={
              selfie
                ? "image/jpeg,image/png"
                : "image/jpeg,image/png,application/pdf"
            }
            {...(selfie ? { capture: "user" as const } : {})}
            required
          />
        )}
      </FormField>
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? "Uploading…" : "Upload"}
      </Button>
      <p role="status" className={message?.error ? "text-destructive" : ""}>
        {message?.text ?? ""}
      </p>
    </form>
  );
}

export type Live =
  | {
      step: string;
      pan: boolean;
      aadhaar: boolean;
      gst: boolean;
      photoPending: boolean;
    }
  | undefined;

/** VoiceLink's states and, once one is chosen, its cities: the KYC address takes their names. */
function PlacePicker() {
  const [states, setStates] = useState<{ id: string; name: string }[]>();
  const [cities, setCities] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    void statesAction().then((r) => setStates(r ?? []));
  }, []);
  return (
    <>
      <FormField id="vl-state" label="State">
        {(c) => (
          <NativeSelect
            {...c}
            name="state"
            required
            defaultValue=""
            disabled={!states}
            onChange={(e) => {
              const id = states?.find((s) => s.name === e.target.value)?.id;
              setCities([]);
              if (id) void citiesAction(id).then((r) => setCities(r ?? []));
            }}
          >
            <option value="" disabled>
              {states ? "Choose a state" : "Loading…"}
            </option>
            {states?.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField id="vl-city" label="City">
        {(c) => (
          <NativeSelect
            {...c}
            name="city"
            required
            defaultValue=""
            disabled={cities.length === 0}
          >
            <option value="" disabled>
              Choose a city
            </option>
            {cities.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
    </>
  );
}

/**
 * KYC in our app, run by VoiceLink: what's typed goes straight to VoiceLink and is neither kept nor logged here.
 * `step` is VoiceLink's current_step (empty before the first one); the booleans say what it has verified.
 */
export function KycWizard({
  step,
  live,
  rejected,
}: {
  step: string | null;
  live: Live;
  rejected: boolean;
}) {
  const [account, setAccount] = useState<"individual" | "business">(
    "individual",
  );
  const [aadhaar, startAadhaar, aadhaarPending] = useActionState(
    () => kycAadhaarAction(),
    {},
  );
  const [final, submit, finalPending] = useActionState(
    () => kycFinalAction(),
    {},
  );
  const current = live?.step || step || "";
  return (
    <div className="grid gap-4">
      {rejected && (
        <p role="note">
          VoiceLink didn&apos;t accept the verification. Check the details below
          and send them again.
        </p>
      )}
      {!current && (
        <StepForm
          title="1. Your details"
          action={kycDetailsAction}
          label="Save and continue"
        >
          <FormField id="vl-account" label="Account type">
            {(c) => (
              <NativeSelect
                {...c}
                name="accountType"
                value={account}
                onChange={(e) => setAccount(e.target.value as typeof account)}
              >
                <option value="individual">Individual</option>
                <option value="business">Business</option>
              </NativeSelect>
            )}
          </FormField>
          {account === "business" && (
            <Text
              id="vl-biz"
              label="Business name"
              name="businessName"
              required
              maxLength={120}
            />
          )}
          <Text
            id="vl-name"
            label="Full name"
            name="fullName"
            required
            maxLength={120}
          />
          <Text
            id="vl-phone"
            label="Phone"
            name="phone"
            type="tel"
            required
            maxLength={20}
          />
          <Text
            id="vl-addr"
            label="Billing address"
            name="billingAddress"
            required
            maxLength={300}
          />
          <PlacePicker />
          <Text
            id="vl-pin"
            label="Pincode"
            name="pincode"
            inputMode="numeric"
            required
            pattern="[0-9]{6}"
            minLength={6}
            maxLength={6}
          />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="terms" required className="mt-1" />
            <span>I accept VoiceLink&apos;s terms and conditions.</span>
          </label>
        </StepForm>
      )}
      {current === "pan" && !live?.pan && (
        <StepForm title="2. PAN" action={kycPanAction} label="Verify PAN">
          <Text
            id="vl-pan-name"
            label="Name on the PAN"
            name="holder"
            required
            maxLength={120}
          />
          <Text
            id="vl-pan"
            label="PAN number"
            name="number"
            required
            minLength={10}
            maxLength={10}
            className="uppercase"
          />
        </StepForm>
      )}
      {/* VoiceLink allows Aadhaar while its PAN check is still pending, though its step may stay "pan". */}
      {(current === "aadhaar" || current === "pan") && !live?.aadhaar && (
        <div className="grid max-w-md gap-3 rounded-lg border p-4">
          <h3 className="font-medium">3. Aadhaar</h3>
          <p className="text-muted-foreground">
            Once your PAN card is uploaded, you&apos;ll go to DigiLocker to
            confirm your Aadhaar, then come back here.
          </p>
          <form
            action={startAadhaar}
            className="flex flex-wrap items-center gap-3"
          >
            <Button type="submit" className="w-fit" disabled={aadhaarPending}>
              {aadhaarPending
                ? "Opening DigiLocker…"
                : "Verify with DigiLocker"}
            </Button>
            <Message state={aadhaar} />
          </form>
        </div>
      )}
      {current === "gst" && !live?.gst && (
        <StepForm
          title="4. GST (business)"
          action={kycGstAction}
          label="Verify GST"
        >
          <Text
            id="vl-gst"
            label="GST number"
            name="gst"
            required
            minLength={15}
            maxLength={15}
            className="uppercase"
          />
        </StepForm>
      )}
      {/* VoiceLink stays on "pan" until the card is uploaded, even while its own PAN check is still running. */}
      {(live?.pan || current === "pan") && (
        <DocumentUpload type="pan" label="Upload your PAN card to continue" />
      )}
      {live?.aadhaar && (
        <DocumentUpload type="aadhaar" label="Upload your Aadhaar" />
      )}
      {live?.gst && (
        <DocumentUpload type="gst" label="Upload your GST certificate" />
      )}
      {current && (current === "photo" || live?.photoPending) && (
        <DocumentUpload
          type="user_photo"
          label="Take a live photo of yourself"
        />
      )}
      {current === "complete" && (
        <p role="note">
          Submitted. VoiceLink is reviewing it and hasn&apos;t approved it yet.
        </p>
      )}
      {current && current !== "complete" && (
        <form action={submit} className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="outline" disabled={finalPending}>
            {finalPending ? "Sending…" : "Submit for verification"}
          </Button>
          <p className="text-muted-foreground">
            When every step above is done.
          </p>
          <Message state={final} />
        </form>
      )}
    </div>
  );
}
