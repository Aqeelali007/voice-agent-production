import { expect, test, vi } from "vitest";

import { listSavedVoices } from "@/server/voice-library/library";

import {
  addAccountVoice,
  addVoice,
  type AddVoiceState,
  removeSavedVoice,
} from "./actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() })); // only works inside a real request

const START: AddVoiceState = { attempt: 0, values: { voiceId: "", name: "" } };

function form(voiceId: string, name: string) {
  const data = new FormData();
  data.set("voiceId", voiceId);
  data.set("name", name);
  return data;
}

test("a pasted voice ID is checked, then saved and the form cleared", async () => {
  expect(await addVoice(START, form("  ", ""))).toMatchObject({
    attempt: 1,
    errors: { voiceId: "Required", name: "Required" },
  });
  expect(await addVoice(START, form("has space", "Mine"))).toMatchObject({
    values: { voiceId: "has space", name: "Mine" },
    errors: { voiceId: "Paste the voice ID exactly as Cartesia shows it." },
  });
  expect(await listSavedVoices()).toEqual([]);

  expect(await addVoice(START, form(" clone-1 ", " Mine "))).toEqual({
    attempt: 1,
    values: { voiceId: "", name: "" },
    added: "Mine",
  });
  expect((await listSavedVoices()).map((v) => [v.voiceId, v.name])).toEqual([
    ["clone-1", "Mine"],
  ]);
});

test("account voices are added and removed by ID; tampered input is ignored", async () => {
  const savedIds = async () => (await listSavedVoices()).map((v) => v.voiceId);
  const before = await savedIds();

  await addAccountVoice("clone-2", "From account");
  await addAccountVoice("", { not: "a name" });
  expect(await savedIds()).toEqual([...before, "clone-2"]);

  await removeSavedVoice("clone-2");
  expect(await savedIds()).toEqual(before);
});
