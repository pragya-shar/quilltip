import { describe, expect, it } from 'vitest'

import { DUE_AGE_MS, LAG_ALERT_MS } from '../../convex/lib/chain/settler'
import {
  DEFAULT_SETTLE_AFTER_MS,
  SETTLE_CRON_MINUTES,
} from '../../convex/lib/chain/settleSchedule'
import { RESULT_COPY } from '../../lib/copy/payment-states'
import { TAB_HISTORY, TAB_TIP } from '../../lib/copy/tab'
import { SETTLEMENT_DELAY_MIN_MS } from '../../lib/payments/settlement-delay'

/**
 * A run follows an acceptance after DEFAULT_SETTLE_AFTER_MS, and the fallback
 * takes a pair older than DUE_AGE_MS every SETTLE_CRON_MINUTES. That is when
 * the settler starts, not when Stellar testnet has the tip, and the settler
 * can be stopped. So the copy says what is recorded and what it waits for,
 * and names no time.
 */
const NAMES_A_TIME =
  /\b(?:usually|soon|shortly|instantly|immediately|moments?|seconds?|minutes?|hours?|days?)\b|\bright away\b/i

describe('tab tip settlement copy', () => {
  const texts = {
    'quick tip note': TAB_TIP.noPrompt,
    'accepted result': RESULT_COPY.accepted.detail,
    'history row': TAB_HISTORY.accepted,
    'reader’s receipt': TAB_HISTORY.acceptedReceipt.reader,
    'writer’s receipt': TAB_HISTORY.acceptedReceipt.writer,
  }

  it('keeps the defaults that start a run soon after a tip, and again if a run is lost', () => {
    // The run after acceptance, with room for the transaction.
    expect(DEFAULT_SETTLE_AFTER_MS).toBeLessThanOrEqual(30_000)
    // A lost run: the fallback takes the pair within two minutes.
    expect(DUE_AGE_MS + SETTLE_CRON_MINUTES * 60_000).toBeLessThanOrEqual(
      120_000
    )
  })

  it('shows the delay notice at the age of the settler’s first lag alert', () => {
    // The screens say "taking longer than usual" when the settler itself
    // first counts the tip as late, and not after a lost run or two.
    expect(SETTLEMENT_DELAY_MIN_MS).toBe(LAG_ALERT_MS[0])
    expect(SETTLEMENT_DELAY_MIN_MS).toBeGreaterThan(
      2 * (DUE_AGE_MS + SETTLE_CRON_MINUTES * 60_000)
    )
  })

  for (const [where, text] of Object.entries(texts)) {
    it(`${where} says that the tip is recorded and still settles, and names no time or amount`, () => {
      // "Recorded on Stellar testnet" is a wallet tip's end. Here Quilltip
      // recorded it, and the network has not.
      expect(text).toMatch(/Quilltip record(?:s|ed)|recorded by Quilltip/i)
      expect(text).not.toMatch(/recorded on Stellar/i)
      expect(text).toMatch(/\bsettle[sd]\b.*Stellar testnet/)
      expect(text).not.toMatch(NAMES_A_TIME)
      expect(text).not.toMatch(/XLM/)
    })
  }

  it('says that nobody is paid before the tip settles', () => {
    for (const text of [
      RESULT_COPY.accepted.detail,
      TAB_HISTORY.acceptedReceipt.reader,
      TAB_HISTORY.acceptedReceipt.writer,
    ])
      expect(text).toContain('only after it settles')
  })

  it('finds the time in the earlier sentences', () => {
    for (const earlier of [
      'Settles on Stellar testnet, usually within a minute',
      'Settles on Stellar testnet within a minute',
      'Settles on Stellar testnet soon',
      'Settles on Stellar testnet right away',
    ])
      expect(earlier).toMatch(NAMES_A_TIME)
  })
})
