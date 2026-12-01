/**
 * The class of each signer's stop (`stopClassOf`, system/money/tipOutcome.ts):
 * what it means for the reader's next press. Every stop is a confirmed
 * refusal (nothing was signed); a mismatch or a full key is final, with no
 * retry.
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
  STOPPED_below_limit: 'retry',
  STOPPED_price_out_of_bounds: 'pause',
  STOPPED_key_missing: 'device',
  STOPPED_key_unusable: 'device',
  STOPPED_ledger_mismatch: 'device',
  STOPPED_pair_full: 'limit',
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

  it('is final, with no retry, only when the server and the page disagree, or the key is full', () => {
    for (const [code, kind] of Object.entries(CLASSES)) {
      const ended = onJob(sending, { status: 'failed', code })
      expect(ended.phase).toBe('failed')
      if (ended.phase !== 'failed') continue
      expect(ended.final).toBe(
        kind === 'mismatch' || kind === 'limit' ? 'mismatch' : undefined
      )
      expect(ended.requestId).toBe(sending.requestId)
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

  it('a press refused because the price rose before its prepare is the pause met at that press only while tips are paused', () => {
    const rose = { status: 'failed' as const, code: 'STOPPED_below_limit' }
    expect(onJob(sending, rose)).toEqual({
      phase: 'failed',
      code: 'STOPPED_below_limit',
      amount: sending.amount,
      requestId: sending.requestId,
    })
    expect(onJob(sending, rose, true)).toEqual({
      phase: 'failed',
      code: 'STOPPED_price_out_of_bounds',
      amount: sending.amount,
      requestId: sending.requestId,
    })
    // Any other code is shown as it came, paused or not.
    for (const code of [...Object.keys(CLASSES), 'TAB_STALE_PREPARE'])
      if (code !== 'STOPPED_below_limit')
        expect(onJob(sending, { status: 'failed', code }, true)).toEqual(
          onJob(sending, { status: 'failed', code })
        )
  })
})

describe('a final refusal', () => {
  it('is a mismatch or limit stop, or the server’s Tab configuration refusing, and nothing else', () => {
    for (const [code, kind] of Object.entries(CLASSES))
      expect(refusalIsFinal(code)).toBe(kind === 'mismatch' || kind === 'limit')
    for (const code of ['TAB_CONTRACT_MISMATCH', 'TAB_ACCEPTOR_MISMATCH']) {
      expect(refusalIsFinal(code)).toBe(true)
      expect(tipOutcome(code)).toBe('refused')
    }
    for (const code of ['TAB_STALE_PREPARE', 'TAB_OVER_BALANCE', 'NOT_SENT'])
      expect(refusalIsFinal(code)).toBe(false)
  })
})

describe('the edges of the classes', () => {
  it('a retry, pause or device stop is never final', () => {
    for (const code of [
      'STOPPED_above_limit',
      'STOPPED_below_limit',
      'STOPPED_price_out_of_bounds',
      'STOPPED_key_missing',
    ])
      expect(refusalIsFinal(code)).toBe(false)
  })

  it('an ordinary refused code is never final', () => {
    expect(tipOutcome('TAB_OVER_BALANCE')).toBe('refused')
    expect(refusalIsFinal('TAB_OVER_BALANCE')).toBe(false)
  })

  it('a code that is not a stop has no class', () => {
    expect(stopClassOf('TAB_CONTRACT_MISMATCH')).toBeNull()
  })

  it('an unknown stop reason has no class', () => {
    expect(stopClassOf('STOPPED_something_new')).toBeNull()
  })
})
