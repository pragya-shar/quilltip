import { firstName } from '@/system/money/firstName'

/** The reader's row on Today: the newest thanks they have not seen here. */
export type ThanksSummary = {
  /** The writer as the words name them ("Tomás", "The writer"). */
  writer: string
  title: string
  href: string
  /** When the thanks was said: the seen time once the row has shown. */
  newestAt: number
  /** The receipt it was said for, where the balance's dot leads; null from a
   * server that does not say. */
  tip: string | null
}

/** What `thanks.received` answers, as far as the row reads it. */
type Received = {
  newestAt: number
  receiptId?: string
  writerName: string
  article: { title: string; href: string }
}

/**
 * The writer as "Tomás thanked you" names them, by the rule of
 * `thankerName` in lib/payments/thanks.ts, which Today's first load does not
 * carry: the first name, or "The writer".
 */
function thanker(writerName: string): string {
  const name = firstName(writerName)
  return name === 'the writer' ? 'The writer' : name
}

/** A thanks older than this never shows. */
export const THANKS_SHOW_MS = 30 * 24 * 60 * 60 * 1000

/**
 * The row for the newest thanks, or none when this browser showed it to the
 * reader already (`seenAt`), or when it is older than THANKS_SHOW_MS. The
 * server answers only a thanks whose article has a public link now.
 */
export function thanksToShow(
  received: Received | null | undefined,
  seenAt: number | null,
  now = Date.now()
): ThanksSummary | null | undefined {
  if (!received) return received
  const { newestAt, receiptId, writerName, article } = received
  if (now - newestAt > THANKS_SHOW_MS) return null
  if (seenAt !== null && newestAt <= seenAt) return null
  return {
    writer: thanker(writerName),
    title: article.title,
    href: article.href,
    newestAt,
    tip: receiptId ?? null,
  }
}
