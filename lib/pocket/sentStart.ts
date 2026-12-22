'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  markSentStartShown,
  onSentWithdrawalChange,
  peekSentStart,
  sentWithdrawalEnds,
} from './balanceWithdraw'

/** `asked`: sent, and the network's answer is not known here. `started`:
 * Stellar testnet confirmed it. Null: nothing to say. */
export type SentStart = 'asked' | 'started' | null

/**
 * A start of this balance's withdrawal that this tab sent and the balance
 * read does not show yet. Stellar testnet answers in seconds; the balance
 * follows once Quilltip has read the network, a minute or more later. In
 * between the server still reads the balance as open, so the page must not:
 * it offers no second start, and adding money says that it cancels the
 * withdrawal, as it does for a balance that reads as being withdrawn.
 *
 * From the tab's own note of the sent start (./balanceWithdraw), by the
 * account that sent it, so it holds across a reload. Another tab or device
 * has no note. Once the balance reads as being withdrawn the note is marked
 * as shown and says nothing more here, so it cannot speak for a later, open
 * balance; it is never cleared here, because the sheet that follows the
 * request still reads it.
 */
export function useSentStart(
  userId: string | null,
  closing: boolean
): SentStart {
  const [, readAgain] = useState(0)
  const read = useSyncExternalStore(
    onSentWithdrawalChange,
    () => {
      const note = peekSentStart(userId, Date.now())
      return note
        ? `${note.confirmedAt === undefined ? 'asked' : 'started'} ${note.hash}`
        : null
    },
    () => null
  )
  const hash = read ? read.slice(read.indexOf(' ') + 1) : null
  useEffect(() => {
    if (closing && hash) markSentStartShown(hash)
  }, [closing, hash])
  // At its end the note is read again, and the page goes by the balance
  // read alone, as before.
  useEffect(() => {
    if (!read) return
    const note = peekSentStart(userId, Date.now())
    if (!note) return
    const timer = setTimeout(
      () => readAgain((n) => n + 1),
      sentWithdrawalEnds(note) - Date.now() + 100
    )
    return () => clearTimeout(timer)
  }, [read, userId])
  if (!read || closing) return null
  return read.startsWith('started') ? 'started' : 'asked'
}
