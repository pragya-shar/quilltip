import { fetchQuery } from 'convex/nextjs'
import { api } from '@/convex/_generated/api'
import { defaultChoice, publicChoices } from '@/lib/payments/views'
import { withinReadLimit } from '@/shell/public/boundedRead'
import { worthLine } from './deskWords'

/** How long the desk's page waits for the tip terms before it says no
 * amount. */
export const DESK_TERMS_LIMIT_MS = 400

/**
 * The empty desk's first line, on the server: the amount a reader's tip
 * opens at, by the tip button's own source and rule (the public tip terms,
 * then `publicChoices` and `defaultChoice`), so the two cannot drift. When
 * the terms are not known in time, the line names no amount. The page
 * sends the finished sentence; it never changes after it appears.
 */
export async function deskWorthLine(
  limitMs: number = DESK_TERMS_LIMIT_MS
): Promise<string> {
  try {
    const terms = await withinReadLimit(
      fetchQuery(api.balance.publicTipTerms, {}),
      limitMs
    )
    return worthLine(defaultChoice(publicChoices(terms ?? undefined)))
  } catch {
    return worthLine(null)
  }
}
