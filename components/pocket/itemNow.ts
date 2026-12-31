import { useState } from 'react'
import type { ActivityItem } from '@/lib/pocket/types'

/** The same tip on the same side: its row, or the row the server made for
 * its request (a tip still being sent has no row of its own yet). A writer's
 * rows name no request. */
const sameTip = (a: ActivityItem, b: ActivityItem) =>
  a.role === b.role &&
  (a.id === b.id || (a.requestId !== null && a.requestId === b.requestId))

export type ItemNow = {
  item: ActivityItem
  /** The list holds it now: false while `item` is what was last known. */
  listed: boolean
}

/**
 * The tip as its list knows it now, for a receipt that was opened with
 * `opened` and stays open while the tip moves on. While the list does not
 * hold it (it loads again, or starts from its first page), the last known
 * state stays: nothing goes back. That state is of this tip only: opened
 * with another one, the receipt starts from what it was opened with.
 */
export function useItemNow(
  opened: ActivityItem,
  list: readonly ActivityItem[]
): ItemNow {
  const [last, setLast] = useState(opened)
  const now = list.find((item) => sameTip(item, opened))
  if (now && now !== last) setLast(now)
  return {
    item: now ?? (sameTip(last, opened) ? last : opened),
    listed: now !== undefined,
  }
}
