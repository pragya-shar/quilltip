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
 * The tab tip copy states when a tip settles from the settler's own rule: a
 * run follows an acceptance after DEFAULT_SETTLE_AFTER_MS, and the fallback
 * takes a pair older than DUE_AGE_MS every SETTLE_CRON_MINUTES. The copy may
 * say "usually within a minute" only while those defaults keep it true.
 */
describe('tab tip settlement copy', () => {
  const texts = {
    'quick tip note': TAB_TIP.noPrompt,
    'accepted result': RESULT_COPY.accepted.detail,
    'history row': TAB_HISTORY.accepted,
  }

  it('rests on defaults that settle a tip within a minute, and soon after if a run is lost', () => {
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
    it(`${where} says when a tip settles, and names no amount or hour rule`, () => {
      expect(text).toContain('usually within a minute')
      expect(text).toContain('Stellar testnet')
      expect(text).not.toMatch(/XLM|hours?/i)
    })
  }
})
