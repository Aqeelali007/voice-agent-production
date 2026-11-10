"use server";

import { refresh } from "next/cache";

import { removeVoice, saveVoice } from "@/server/voice-library/library";

type Fields = { voiceId: string; name: string };

export type AddVoiceState = {
  /** Bumped on every submit so the form's inputs restart from `values`. */
  attempt: number;
  values: Fields;
  errors?: Partial<Fields>;
  added?: string;
};

function check({ voiceId, name }: Fields): Partial<Fields> | undefined {
  const errors: Partial<Fields> = {};
  if (!voiceId) errors.voiceId = "Required";
  else if (/\s/.test(voiceId) || voiceId.length > 100)
    errors.voiceId = "Paste the voice ID exactly as Cartesia shows it.";
  if (!name) errors.name = "Required";
  else if (name.length > 80) errors.name = "Keep it under 80 characters.";
  return Object.keys(errors).length ? errors : undefined;
}

/** Adds a Cartesia voice by its pasted ID. */
export async function addVoice(
  previous: AddVoiceState,
  form: FormData,
): Promise<AddVoiceState> {
  const values = {
    voiceId: String(form.get("voiceId") ?? "").trim(),
    name: String(form.get("name") ?? "").trim(),
  };
  const attempt = previous.attempt + 1;
  const errors = check(values);
  if (errors) return { attempt, values, errors };

  saveVoice(values);
  refresh();
  return { attempt, values: { voiceId: "", name: "" }, added: values.name };
}

/** Adds a voice listed from the Cartesia account; the bound arguments come back from the browser, so check them. */
export async function addAccountVoice(voiceId: unknown, name: unknown) {
  const values = { voiceId: String(voiceId).trim(), name: String(name).trim() };
  if (check(values)) return;
  saveVoice(values);
  refresh();
}

export async function removeSavedVoice(voiceId: unknown) {
  removeVoice(String(voiceId));
  refresh();
}
