import { LANGUAGE_NAMES } from "@/lib/format";

// The language picker on "Hire an employee" writes one plain sentence at the end of the description, so the
// builder (which reads only the description) learns it and the user sees and can edit exactly what's sent.

export const LANGUAGES = Object.values(LANGUAGE_NAMES);
export type Language = (typeof LANGUAGES)[number];

const sentence = (language: string) => `Callers mostly speak ${language}.`;
const ANY_SENTENCE = new RegExp(
  `\\s*Callers mostly speak (${LANGUAGES.join("|")})\\.\\s*$`,
);

/** The description with the language sentence replaced, removed (null), or added. */
export function withLanguage(description: string, language: Language | null) {
  const rest = description.replace(ANY_SENTENCE, "");
  if (!language) return rest;
  return rest.trim() === "" ? sentence(language) : `${rest}\n\n${sentence(language)}`;
}
