import type { Money } from '@/hooks/read/payments'

/** The choices sheet's id for a reader whose browser cannot tip from the
 * balance (declared in shell/sheets/read.ts). */
export const NO_KEY_TIP_SHEET = 'read-no-key-tip'

export type NoKeyTipProps = {
  /** The amount the button stated, in its short form ("$1"). */
  amount: Money
  writerName: string
  writerFirstName: string
  /** The chosen line, or null for a tip on the whole article. */
  line: string | null
  /** The address that opens on this line (or this article), absolute. */
  href: string
}

/**
 * The address of the line (or the article) for a browser that can tip:
 * the article with the line's anchor, on this site's origin.
 * (`/p/<code>` replaces it once the line's own address ships.)
 */
export function lineAddress(
  origin: string,
  articleHref: string,
  anchor: string | null
): string {
  // A site path only: never an address on another origin.
  const sitePath = /^\/(?![/\\])/.test(articleHref) ? articleHref : '/'
  const url = new URL(sitePath, origin)
  url.hash = anchor ?? ''
  return url.toString()
}
