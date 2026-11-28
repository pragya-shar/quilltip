import { describe, expect, it } from 'vitest'
import { TAB_REFUSAL_CODES } from '@/lib/payments/failures'
import {
  phaseAfterFailure,
  tipButtonLabel,
  tipNote,
  tipOutcome,
} from '@/system/money/tip'

// Three outcomes, never two: money back is promised only on a confirmed
// refusal, and a tip whose answer was lost says so.
const one = { cents: 100, display: '$1.00', short: '$1' }

describe('the outcome of each failure code', () => {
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

  it.each(['ERROR', 'UNREACHABLE', 'UNAUTHENTICATED'])(
    '%s never left this device, or the server refused the session: refused',
    (code) => {
      expect(tipOutcome(code)).toBe('refused')
    }
  )

  it('a stop before signing is a refusal, whatever its reason', () => {
    expect(tipOutcome('STOPPED_key_expired')).toBe('refused')
    expect(tipOutcome('STOPPED_retry_prepare')).toBe('refused')
  })

  it('a code nobody listed is not known, never "not charged" on a guess', () => {
    expect(tipOutcome('SOMETHING_NEW')).toBe('unknown')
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
