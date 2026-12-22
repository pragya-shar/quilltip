'use client'

import { useCallback, useRef } from 'react'

/** What a money sheet knows of its request when its reader signs out.
 * `ended`: it was sent before, and what became of it is not known here. */
export type SentBefore = 'no' | 'waiting' | 'confirmed' | 'ended'

/** Requests this page sent whose answer is not known, by the sheet that sent
 * them: a sheet can be closed after its send, and opened again. */
const unanswered = new Set<string>()

/**
 * Whether a request of this sheet left the browser: what is said to nobody
 * depends on it. It is set by the call that sends or follows the request,
 * never by a step the sheet shows: an answer can come before the sheet is
 * drawn again. It stays set, also at a later review. Only a refusal before
 * the send takes it back: `submit` (lib/addMoney/services.ts) rejects only
 * when nothing was sent.
 *
 * `sheet` names a sheet with no note of its own to follow: opened again
 * before the network's answer (`answered`), it knows of the request too.
 */
export function useSentRequest(sheet?: string) {
  const sent = useRef(sheet !== undefined && unanswered.has(sheet))
  const sending = useCallback(
    async (submit: () => Promise<string>): Promise<string> => {
      const before = sent.current
      sent.current = true
      const known = sheet === undefined || unanswered.has(sheet)
      if (sheet !== undefined) unanswered.add(sheet)
      try {
        return await submit()
      } catch (error) {
        sent.current = before
        if (sheet !== undefined && !known) unanswered.delete(sheet)
        throw error
      }
    },
    [sheet]
  )
  /** The network gave its answer: confirmed, refused, or out of time. */
  const answered = useCallback(() => {
    if (sheet !== undefined) unanswered.delete(sheet)
  }, [sheet])
  return { sent, sending, answered }
}
