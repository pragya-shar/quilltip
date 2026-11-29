import type { Money } from '@/hooks/read/payments'
import type { KeyCause } from './protectedKey'

/** The choices sheet's id for a reader whose browser cannot tip from the
 * balance (declared in shell/sheets/read.ts). */
export const NO_KEY_TIP_SHEET = 'read-no-key-tip'

export type NoKeyTipProps = {
  /** The amount the button stated, in its short form ("$1"), if known. */
  amount: Money | null
  writerName: string
  writerFirstName: string
  /** The chosen line, or null for a tip on the whole article. */
  line: string | null
  /** The article's path and the line's anchor: the sheet builds the link. */
  articleHref: string
  anchor: string | null
  /** The balance covers this tip. */
  funded: boolean
  /** Why this browser cannot (no Web Locks, a private window), if known. */
  cause: KeyCause
}
