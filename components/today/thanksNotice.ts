import { firstName } from '@/system/money/firstName'

/** The reader's row on Today: the newest thanks they have not seen here. */
export type ThanksSummary = {
  /** The writer as the words name them ("Tomás", "The writer"). */
  writer: string
  title: string
  href: string
  /** When the thanks was said: the row's seen time once it is pressed. */
  newestAt: number
}

/** What `thanks.received` answers, as far as the row reads it. */
type Received = {
  newestAt: number
  writerName: string
  article: { title: string; href: string | null }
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
 * The row for the newest thanks, or none when this browser's reader pressed
 * it already (`seenAt`), when it is older than THANKS_SHOW_MS, or when its
 * article has no public link now. It says no number.
 */
export function thanksToShow(
  received: Received | null | undefined,
  seenAt: number | null,
  now = Date.now()
): ThanksSummary | null | undefined {
  if (!received) return received
  const { newestAt, writerName, article } = received
  if (!article.href) return null
  if (now - newestAt > THANKS_SHOW_MS) return null
  if (seenAt !== null && newestAt <= seenAt) return null
  return {
    writer: thanker(writerName),
    title: article.title,
    href: article.href,
    newestAt,
  }
}
