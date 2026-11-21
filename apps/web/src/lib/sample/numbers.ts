import type { SampleNumber } from "./data";

// Finding a number to buy on /numbers (sample data): by kind, and by digits anywhere in the number.

export const NUMBERS_PAGE = 8;

/** The search box's example: digits that some mobile and some landline sample number contain. */
export const SEARCH_EXAMPLE = "1456";

/** The numbers of a kind whose digits contain the query's digits; other characters in the query are ignored. */
export function findNumbers(
  numbers: SampleNumber[],
  kind: SampleNumber["kind"],
  query: string,
) {
  const digits = query.replace(/\D/g, "");
  return numbers.filter(
    (n) => n.kind === kind && n.number.replace(/\D/g, "").includes(digits),
  );
}
