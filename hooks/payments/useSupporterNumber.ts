'use client'

import { useEffect, useState } from 'react'
import { useConvex } from 'convex/react'
import { api } from '@/lib/convex/api'

/**
 * The reader's supporter number for one tip, by its request id. Asked once
 * when the receipt opens, not as a live subscription: the server reads up to
 * about 2,000 rows to answer. Null until it answers, and for good when there
 * is no number, the server refuses, or the call fails: a receipt never shows
 * a problem for it. No request id asks nothing.
 */
export function useSupporterNumber(requestId: string | null): number | null {
  const client = useConvex()
  const [answer, setAnswer] = useState<{
    requestId: string
    number: number
  } | null>(null)
  useEffect(() => {
    if (!client || !requestId) return
    let live = true
    // Async, so a read that throws at once is a rejection like any other.
    const ask = async () => client.query(api.supporters.mine, { requestId })
    ask().then(
      (mine) => {
        if (live && mine) setAnswer({ requestId, number: mine.number })
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [client, requestId])
  return answer?.requestId === requestId ? answer.number : null
}
