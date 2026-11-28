import { describe, expect, it } from 'vitest'
import { TAB_REFUSAL_CODES } from '@/lib/payments/failures'
import {
  TIP_OUTCOMES,
  phaseAfterFailure,
  tipButtonLabel,
  tipNote,
  tipOutcome,
} from '@/system/money/tip'

// Three outcomes, never two: money back is promised only on a confirmed
// refusal, and a tip whose answer was lost says so.
const one = { cents: 100, display: '$1.00', short: '$1' }

describe('the outcome of each failure code', () => {
  it('every refusal code the payment layer knows has its own row', () => {
    const missing = TAB_REFUSAL_CODES.filter((code) => !(code in TIP_OUTCOMES))
    expect(missing, 'Add a row to TIP_OUTCOMES in system/money/tip.ts').toEqual(
      []
    )
    // And no TAB_ row the payment layer no longer has.
    const stale = Object.keys(TIP_OUTCOMES).filter(
      (code) => code.startsWith('TAB_') && !TAB_REFUSAL_CODES.includes(code)
    )
    expect(stale).toEqual([])
  })

  it.each(
    TAB_REFUSAL_CODES.filter((code) => code !== 'TAB_DUPLICATE_REFERENCE')
  )('%s is a refusal the server confirmed: nothing was paid', (code) => {
    expect(tipOutcome(code)).toBe('refused')
  })

  it('an identical submit already accepted is sent', () => {
    expect(tipOutcome('TAB_DUPLICATE_REFERENCE')).toBe('sent')
  })

  it('a signed tip with no answer is not known', () => {
    expect(tipOutcome('UNCONFIRMED')).toBe('unknown')
  })

  it.each([
    [
      'ERROR',
      'it failed before the signed submit was saved, so it was never sent',
    ],
    ['UNREACHABLE', 'the prepare was not reached, so nothing was signed'],
    ['EXPIRED', 'its window ended and the session never listed it as accepted'],
    ['UNAUTHENTICATED', 'the session refused the submit'],
  ])('%s is refused: %s', (code) => {
    expect(tipOutcome(code)).toBe('refused')
  })

  it.each([
    'STOPPED_wrong_tab',
    'STOPPED_wrong_reader',
    'STOPPED_malformed',
    'STOPPED_inconsistent',
    'STOPPED_pair_full',
    'STOPPED_above_limit',
    'STOPPED_key_missing',
    'STOPPED_key_unusable',
    'STOPPED_ledger_mismatch',
  ])('%s stopped before signing: refused', (code) => {
    expect(tipOutcome(code)).toBe('refused')
  })

  it('a code with no row is not known, never "not charged" on a guess', () => {
    expect(tipOutcome('SOMETHING_NEW')).toBe('unknown')
    expect(tipOutcome('TAB_SOMETHING_NEW')).toBe('unknown')
    expect(tipOutcome('STOPPED_something_new')).toBe('unknown')
  })
})

describe('the control after a failure', () => {
  it('a refusal says the money is back and offers Try again', () => {
    const state = phaseAfterFailure('TAB_OVER_KEY_LIMIT', one)
    expect(state.phase).toBe('failed')
    expect(tipNote(state)).toBe(
      'That tip did not go through. Your $1 is back in your balance. You were not charged.'
    )
    expect(tipButtonLabel(state, one, 'article')).toBe('Try again: tip $1')
  })

  it('not known: "Checking your tip", no promise about money, no Try again', () => {
    const state = phaseAfterFailure('UNCONFIRMED', one)
    expect(state.phase).toBe('checking')
    expect(tipNote(state)).toBeNull()
    expect(tipButtonLabel(state, one, 'article')).toBe('Checking your tip $1')
  })

  it('the reply lost after acceptance, then the same request again: Sent', () => {
    // The first answer was lost: not known.
    expect(phaseAfterFailure('UNCONFIRMED', one).phase).toBe('checking')
    // The page reconciles with the same signed voucher; the server says it
    // already accepted it.
    const after = phaseAfterFailure('TAB_DUPLICATE_REFERENCE', one)
    expect(after.phase).toBe('sent')
    expect(tipNote(after)).toBeNull()
    expect(tipButtonLabel(after, one, 'article')).toBe('Sent $1')
  })
})
