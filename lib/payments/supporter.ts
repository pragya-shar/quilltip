/** The server counts this far (`convex/supporters.ts`) and gives no number
 * past it. */
export const SUPPORTERS_COUNTED = 2_000

/**
 * The reader's supporter line on a receipt: "You're supporter 12 of this
 * article." It counts readers, not tips, and only the reader sees it. Null
 * (no number, or one that is not a place in a count) is no line.
 */
export function supporterWords(number: number | null): string | null {
  if (number === null || !Number.isSafeInteger(number) || number < 1)
    return null
  return number === 1
    ? 'You’re the first supporter of this article.'
    : `You’re supporter ${number.toLocaleString('en-US')} of this article.`
}
