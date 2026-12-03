"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  browseVoicelink,
  buyVoicelinkNumber,
  checkVoicelinkKyc,
  listCities,
  listStates,
  pickVoicelinkNumber,
  startKycAadhaar,
  submitKycDetails,
  submitKycFinal,
  submitKycGst,
  submitKycPan,
} from "@/server/telephony/voicelink-numbers";
import { syncVoicelinkNumbers } from "@/server/telephony/voicelink-sync";
import { requireOrg } from "@/server/tenancy";

// Server actions for the VoiceLink card. KYC data in these forms goes straight to VoiceLink: nothing here keeps it.

const refresh = () => revalidatePath("/", "layout");

export type VoicelinkState = {
  error?: string;
  done?: boolean;
  notice?: string;
};

export async function browseVoicelinkAction(
  type: string,
  search: string,
  page: number,
) {
  return browseVoicelink(await requireOrg(), type, search, page);
}

export async function pickVoicelinkAction(didId: string) {
  const result = await pickVoicelinkNumber(await requireOrg(), didId);
  refresh(); // the workspace's client may have been opened before a later failure
  return result;
}

export async function statesAction() {
  return listStates(await requireOrg());
}

export async function citiesAction(stateId: string) {
  return listCities(await requireOrg(), stateId);
}

const field = (form: FormData, name: string) => {
  const value = String(form.get(name) ?? "").trim();
  return value || undefined;
};

export async function kycDetailsAction(
  _: VoicelinkState,
  form: FormData,
): Promise<VoicelinkState> {
  const result = await submitKycDetails(await requireOrg(), {
    terms: form.get("terms") === "on",
    accountType: field(form, "accountType"),
    businessName: field(form, "businessName"),
    fullName: field(form, "fullName"),
    phone: field(form, "phone"),
    billingAddress: field(form, "billingAddress"),
    state: field(form, "state"),
    city: field(form, "city"),
    pincode: field(form, "pincode"),
  });
  if (result.error) return { error: result.error };
  refresh();
  return { done: true };
}

export async function kycPanAction(
  _: VoicelinkState,
  form: FormData,
): Promise<VoicelinkState> {
  const result = await submitKycPan(await requireOrg(), {
    holder: field(form, "holder"),
    number: field(form, "number")?.toUpperCase(),
  });
  if (result.error) return { error: result.error };
  refresh();
  return {
    done: true,
    ...("notice" in result && result.notice && { notice: result.notice }),
  };
}

export async function kycGstAction(
  _: VoicelinkState,
  form: FormData,
): Promise<VoicelinkState> {
  const result = await submitKycGst(await requireOrg(), {
    gst: field(form, "gst")?.toUpperCase(),
  });
  if (result.error) return { error: result.error };
  refresh();
  return { done: true };
}

/** On to DigiLocker (Aadhaar), VoiceLink's own page; it sends the person back to the return route. */
export async function kycAadhaarAction(): Promise<VoicelinkState> {
  const result = await startKycAadhaar(await requireOrg());
  if (!result.redirect) return { error: result.error };
  redirect(result.redirect);
}

export async function kycFinalAction(): Promise<VoicelinkState> {
  const result = await submitKycFinal(await requireOrg());
  if (result.error) return { error: result.error };
  refresh();
  return { done: true };
}

export async function checkVoicelinkKycAction(): Promise<VoicelinkState> {
  const kyc = await checkVoicelinkKyc(await requireOrg());
  refresh();
  return kyc
    ? { done: true }
    : {
        error:
          "VoiceLink couldn't be reached, or you're checking too often. Try again in a minute.",
      };
}

/** "Refresh numbers" (and "Retry setup" on a platform-assigned one). */
export async function refreshVoicelinkNumbersAction(): Promise<VoicelinkState> {
  const result = await syncVoicelinkNumbers(await requireOrg(), true);
  refresh();
  return result.error ? result : { done: true };
}

export async function buyVoicelinkAction(shownPaise: number) {
  const result = await buyVoicelinkNumber(await requireOrg(), shownPaise);
  refresh(); // also after a failure: the number may be bought and need its setup retried
  return result;
}
