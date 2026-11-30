import type { Redirect } from './types'

/**
 * The writer package's redirects. Owned by that package. A reserved word
 * with no page of its own is sent home by the writer page itself
 * (`reservedWordRedirect`), not listed here.
 */
export const redirects: readonly Redirect[] = []
