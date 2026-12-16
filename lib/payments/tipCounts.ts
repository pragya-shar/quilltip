import type { ActivityItem } from './types'

/**
 * Whether a tip counts now, as the server counts it
 * (`convex/lib/counts/sync.ts`): in full once it is accepted, and only for
 * the part that was paid when it was not paid in full. A tip still being
 * sent, or one nothing of which was paid, does not count: it has no
 * supporter number and cannot be thanked.
 */
export function tipCounts(
  item: Pick<ActivityItem, 'status'> & { paid: { cents: number } }
): boolean {
  return (
    item.status === 'sent' ||
    item.status === 'on-chain' ||
    (item.status === 'not-paid' && item.paid.cents > 0)
  )
}
