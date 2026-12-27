import { useMemo } from 'react'
import { useConvex } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { activityItemOf } from '@/lib/payments/views'
import type { ActivityItem } from './types'

/** Reads one tip by its receipt's id; null for one that is not the signed-in
 * reader's own. Rejects when it could not be read. */
export type AskTip = (receiptId: string) => Promise<ActivityItem | null>

/** One question, one answer (`activity.sent`): nothing stays subscribed. */
export function useAskTip(): AskTip {
  const client = useConvex()
  return useMemo(
    () => async (receiptId) => {
      const entry = await client.query(api.activity.sent, { receiptId })
      return entry && activityItemOf(entry, Date.now())
    },
    [client]
  )
}
