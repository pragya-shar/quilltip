'use client'

import { useCallback, useRef } from 'react'

/**
 * Whether a request of this sheet left the browser: what is said to nobody
 * depends on it. It is set by the call that sends or follows the request,
 * never by a step the sheet shows: an answer can come before the sheet is
 * drawn again. It stays set, also at a later review. Only a refusal before
 * the send takes it back: `submit` (lib/addMoney/services.ts) rejects only
 * when nothing was sent.
 */
export function useSentRequest() {
  const sent = useRef(false)
  const sending = useCallback(
    async (submit: () => Promise<string>): Promise<string> => {
      const before = sent.current
      sent.current = true
      try {
        return await submit()
      } catch (error) {
        sent.current = before
        throw error
      }
    },
    []
  )
  return { sent, sending }
}
