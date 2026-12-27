import { useState } from 'react'
import type { ActivityItem } from '@/lib/pocket/types'

/** The same tip: its row, or the row the server made for its request (a tip
 * still being sent has no row of its own yet). A writer's rows name no
 * request. */
const sameTip = (a: ActivityItem, b: ActivityItem) =>
  a.id === b.id || (a.requestId !== null && a.requestId === b.requestId)

/**
 * The tip as its list knows it now, for a receipt that was opened with
 * `opened` and stays open while the tip moves on. While the list does not
 * hold it (it loads again, or starts from its first page), the last known
 * state stays: nothing goes back.
 */
export function useItemNow(
  opened: ActivityItem,
  list: readonly ActivityItem[]
): ActivityItem {
  const [last, setLast] = useState(opened)
  const now = list.find((item) => sameTip(item, opened))
  if (now && now !== last) setLast(now)
  return now ?? last
}
