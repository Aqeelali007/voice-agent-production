// Cartesia's list-voices API (docs.cartesia.ai/api-reference/voices/list, read 2026-11-10).
const VOICES_URL = "https://api.cartesia.ai/voices";
const API_VERSION = "2026-08-14";
const MAX_PAGES = 10; // shortcut: lists up to 1,000 voices; page through on demand if an account ever has more

export type CartesiaVoice = {
  id: string;
  name: string;
  description: string;
  language: string;
};

type VoicesPage = {
  data: CartesiaVoice[];
  has_more: boolean;
  next_page: string | null;
};

/** The voices your Cartesia organization owns: your clones, not Cartesia's public library. */
export async function listOwnCartesiaVoices(
  apiKey: string,
  fetchPage: typeof fetch = fetch,
): Promise<CartesiaVoice[]> {
  const voices: CartesiaVoice[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(VOICES_URL);
    url.searchParams.set("is_owner", "true");
    url.searchParams.set("limit", "100");
    if (after) url.searchParams.set("starting_after", after);

    const response = await fetchPage(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Cartesia-Version": API_VERSION,
      },
    });
    if (!response.ok) {
      throw new Error(`Cartesia answered HTTP ${response.status}`);
    }
    const body = (await response.json()) as VoicesPage;
    voices.push(
      ...body.data.map(({ id, name, description, language }) => ({
        id,
        name,
        description,
        language,
      })),
    );
    if (!body.has_more || !body.next_page) break;
    after = body.next_page;
  }
  return voices;
}
