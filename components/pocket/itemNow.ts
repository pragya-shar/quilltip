import { useState, useSyncExternalStore } from 'react'
import { pageOutbox } from '@/lib/payments/outbox'
import { idNow } from '@/lib/pocket/keptTip'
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

const onOutbox = (changed: () => void) => pageOutbox().subscribe(changed)

/**
 * The tip as its list knows it now, for a receipt that was opened with
 * `opened` and stays open while the tip moves on. While the list does not
 * hold it (it loads again, or starts from its first page), the last known
 * state stays: nothing goes back. That state is of this tip only: opened
 * with another one, the receipt starts from what it was opened with. A tip
 * that got a new request id since (`idNow`) is still the same one.
 */
export function useItemNow(
  opened: ActivityItem,
  list: readonly ActivityItem[]
): ItemNow {
  const [last, setLast] = useState({ opened, item: opened })
  const known = sameTip(last.opened, opened) ? last.item : opened
  const { requestId } = known
  const id = useSyncExternalStore(
    onOutbox,
    () => (requestId === null ? null : idNow(requestId)),
    () => requestId
  )
  const now =
    list.find((item) => sameTip(item, known)) ??
    list.find((item) => sameTip(item, { ...known, requestId: id }))
  if (now && now !== last.item) setLast({ opened, item: now })
  return { item: now ?? known, listed: now !== undefined }
}
