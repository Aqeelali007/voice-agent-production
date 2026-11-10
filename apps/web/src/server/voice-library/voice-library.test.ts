import { describe, expect, test, vi } from "vitest";

import { orderForLanguage } from "@/lib/voices";

import { listOwnCartesiaVoices } from "./cartesia";
import {
  isKnownVoice,
  listLibraryVoices,
  removeVoice,
  saveVoice,
} from "./library";
import { SARVAM_VOICES } from "./sarvam";

describe("Sarvam catalogue", () => {
  test("has every voice once, labelled like the voice service labels them", () => {
    expect(SARVAM_VOICES).toHaveLength(224 + 37);
    expect(new Set(SARVAM_VOICES.map((v) => v.voiceId)).size).toBe(261);
    expect(
      SARVAM_VOICES.find((v) => v.voiceId === "kavitha_te_conversation"),
    ).toEqual({
      provider: "sarvam",
      voiceId: "kavitha_te_conversation",
      label: "Kavitha · conversation",
      group: "Sarvam Bulbul v4-flash · Telugu",
      languageTag: "te",
    });
    expect(SARVAM_VOICES.find((v) => v.voiceId === "priya")).toMatchObject({
      label: "Priya",
      group: "Sarvam Bulbul v3 · all languages",
      languageTag: null,
    });
  });

  test("an agent's own language comes first, then voices for any language", () => {
    const groups = [
      ...new Set(orderForLanguage(SARVAM_VOICES, "te-IN").map((v) => v.group)),
    ];
    expect(groups.slice(0, 2)).toEqual([
      "Sarvam Bulbul v4-flash · Telugu",
      "Sarvam Bulbul v3 · all languages",
    ]);
  });
});

describe("Cartesia voices", () => {
  const page = (body: object) =>
    new Response(JSON.stringify(body), { status: 200 });
  const voice = (id: string) => ({
    id,
    name: `Voice ${id}`,
    description: "",
    language: "te",
    is_owner: true,
  });

  test("lists the account's own voices across pages", async () => {
    const fetchPage = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        page({ data: [voice("a")], has_more: true, next_page: "a" }),
      )
      .mockResolvedValueOnce(
        page({ data: [voice("b")], has_more: false, next_page: null }),
      );

    const voices = await listOwnCartesiaVoices("sk_car_test", fetchPage);

    expect(voices.map((v) => v.id)).toEqual(["a", "b"]);
    expect(voices[0]).toEqual({
      id: "a",
      name: "Voice a",
      description: "",
      language: "te",
    });
    const [firstUrl, init] = fetchPage.mock.calls[0];
    expect(String(firstUrl)).toBe(
      "https://api.cartesia.ai/voices?is_owner=true&limit=100",
    );
    expect(init?.headers).toEqual({
      Authorization: "Bearer sk_car_test",
      "Cartesia-Version": "2026-08-14",
    });
    expect(String(fetchPage.mock.calls[1][0])).toContain("starting_after=a");
  });

  test("a rejected key is an error, not an empty list", async () => {
    const fetchPage = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{}", { status: 401 }));
    await expect(listOwnCartesiaVoices("bad", fetchPage)).rejects.toThrow(
      "HTTP 401",
    );
  });
});

describe("library", () => {
  test("saved Cartesia voices are listed first and can be renamed or removed", async () => {
    saveVoice({ voiceId: "clone-1", name: "My voice" });
    saveVoice({ voiceId: "clone-1", name: "Aqeel" });
    const [first] = await listLibraryVoices();
    expect(first).toEqual({
      provider: "cartesia",
      voiceId: "clone-1",
      label: "Aqeel",
      group: "Cartesia · your voices",
      languageTag: null,
    });

    removeVoice("clone-1");
    expect((await listLibraryVoices()).length).toBe(261);
  });

  test("knows which voices an agent may use", () => {
    saveVoice({ voiceId: "clone-2", name: "Clone" });
    expect(
      isKnownVoice({ provider: "sarvam", voice_id: "kavitha_te_conversation" }),
    ).toBe(true);
    expect(isKnownVoice({ provider: "sarvam", voice_id: "nobody" })).toBe(
      false,
    );
    expect(isKnownVoice({ provider: "cartesia", voice_id: "clone-2" })).toBe(
      true,
    );
    expect(isKnownVoice({ provider: "cartesia", voice_id: "unknown" })).toBe(
      false,
    );
  });
});
