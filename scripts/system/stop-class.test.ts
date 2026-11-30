/**
 * The class of each signer's stop (`stopClassOf`, system/money/tipOutcome.ts):
 * what it means for the reader's next press. Every stop is a confirmed
 * refusal (nothing was signed); only a mismatch is final, with no retry.
 */
import { describe, expect, it } from 'vitest'
import {
  refusalIsFinal,
  stopClassOf,
  tipOutcome,
} from '@/system/money/tipOutcome'
import { onJob } from '@/lib/payments/tip-machine'
import { tipAmount } from '@/lib/payments/money'

const CLASSES: Record<string, string> = {
  STOPPED_above_limit: 'retry',
  STOPPED_price_out_of_bounds: 'pause',
  STOPPED_key_missing: 'device',
  STOPPED_key_unusable: 'device',
  STOPPED_ledger_mismatch: 'device',
  STOPPED_pair_full: 'device',
  STOPPED_wrong_tab: 'mismatch',
  STOPPED_wrong_reader: 'mismatch',
  STOPPED_wrong_writer: 'mismatch',
  STOPPED_wrong_token: 'mismatch',
  STOPPED_wrong_key: 'mismatch',
  STOPPED_wrong_article: 'mismatch',
  STOPPED_malformed: 'mismatch',
  STOPPED_inconsistent: 'mismatch',
}

describe('the class of a signer’s stop', () => {
  for (const [code, kind] of Object.entries(CLASSES))
    it(`${code} is ${kind}, and a confirmed refusal`, () => {
      expect(stopClassOf(code)).toBe(kind)
      expect(tipOutcome(code)).toBe('refused')
    })

  it('is none for any other code', () => {
    for (const code of [
      'TAB_STALE_PREPARE',
      'NOT_SENT',
      'STOPPED_',
      'STOPPED_nope',
    ])
      expect(stopClassOf(code)).toBeNull()
  })
})

describe('the control after a stop', () => {
  const sending = {
    phase: 'sending' as const,
    requestId: 'r-1',
    amount: tipAmount(100),
  }

  it('is final, with no retry, only when the server and the page disagree', () => {
    for (const [code, kind] of Object.entries(CLASSES)) {
      const ended = onJob(sending, { status: 'failed', code })
      expect(ended.phase).toBe('failed')
      if (ended.phase !== 'failed') continue
      expect(ended.final).toBe(kind === 'mismatch' ? 'mismatch' : undefined)
    }
  })

  it('is never final for an ordinary refusal', () => {
    const ended = onJob(sending, {
      status: 'failed',
      code: 'TAB_STALE_PREPARE',
    })
    expect(ended).toMatchObject({ phase: 'failed' })
    expect('final' in ended && ended.final).toBeFalsy()
  })
})

describe('a final refusal', () => {
  it('is a mismatch stop, or the server’s Tab configuration refusing, and nothing else', () => {
    for (const [code, kind] of Object.entries(CLASSES))
      expect(refusalIsFinal(code)).toBe(kind === 'mismatch')
    for (const code of ['TAB_CONTRACT_MISMATCH', 'TAB_ACCEPTOR_MISMATCH']) {
      expect(refusalIsFinal(code)).toBe(true)
      expect(tipOutcome(code)).toBe('refused')
    }
    for (const code of ['TAB_STALE_PREPARE', 'TAB_OVER_BALANCE', 'NOT_SENT'])
      expect(refusalIsFinal(code)).toBe(false)
  })
})
