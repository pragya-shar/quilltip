'use client'

import { useState } from 'react'
import { TipHistoryReads } from './TipHistoryReads'

/**
 * The wallet page's tip history. "Try again" after a read that did not answer
 * in time starts a new attempt: the reads mount anew, so Convex drops each
 * query whose last subscriber went and asks the server again (#830).
 */
export function WalletActivity() {
  const [attempt, setAttempt] = useState(0)
  return (
    <TipHistoryReads key={attempt} onRetry={() => setAttempt((n) => n + 1)} />
  )
}
