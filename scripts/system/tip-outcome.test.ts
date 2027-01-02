import { describe, expect, it } from 'vitest'
import { TAB_REFUSAL_CODES } from '@/lib/payments/failures'
import { tipButtonLabel } from '@/system/money/tip'
import {
  CHARGE_NOT_CLAIMED,
  TIP_LOST_WORDS,
  phaseShown,
  tipNote,
} from '@/system/money/tipNote'
import { LOST_TIP } from '@/components/pocket/copy'
import { EARLIER_LOST, refusalWords } from '@/components/read/refusalWords'
import {
  phaseAfterReceipt,
  type AcceptedReceipt,
} from '@/system/money/tipReceipt'
import {
  TIP_OUTCOMES,
  phaseAfterFailure,
  refusalIsFinal,
  tipOutcome,
} from '@/system/money/tipOutcome'

// Three outcomes, never two: money back is promised only on a confirmed
// refusal, and a tip whose answer was lost says so.
const one = { cents: 100, display: '$1.00', short: '$1' }

describe('the outcome of each failure code', () => {
  it('every refusal code the payment layer knows has its own row', () => {
    const missing = TAB_REFUSAL_CODES.filter((code) => !(code in TIP_OUTCOMES))
    expect(
      missing,
      'Add a row to TIP_OUTCOMES in system/money/tipOutcome.ts'
    ).toEqual([])
    // And no TAB_ row the payment layer no longer has.
    // Codes the device makes itself, in the server's form.
    const madeOnDevice = ['TAB_RETRY_EXHAUSTED']
    const stale = Object.keys(TIP_OUTCOMES).filter(
      (code) =>
        code.startsWith('TAB_') &&
        !TAB_REFUSAL_CODES.includes(code) &&
        !madeOnDevice.includes(code)
    )
    expect(stale).toEqual([])
  })

  it.each(
    TAB_REFUSAL_CODES.filter(
      (code) =>
        code !== 'TAB_DUPLICATE_REFERENCE' && !CHARGE_NOT_CLAIMED.has(code)
    )
  )('%s is a refusal the server confirmed: nothing was paid', (code) => {
    expect(tipOutcome(code)).toBe('refused')
  })

  it('only the device can end an unsigned press over changed words', () => {
    expect(tipOutcome('TAB_WORDS_CHANGED')).toBe('unknown')
    expect(tipOutcome('WORDS_CHANGED')).toBe('refused')
    const shown = phaseShown(
      { phase: 'failed', code: 'WORDS_CHANGED', amount: one },
      tipOutcome
    )
    expect(shown).toMatchObject({ phase: 'failed', noChargeClaim: true })
    expect(tipNote(shown)).not.toMatch(/charged|try again/i)
  })

  it('TAB_READER_CHANGED stops this press without answering for an earlier tip', () => {
    const code = 'TAB_READER_CHANGED'
    expect(tipOutcome(code)).toBe('refused')
    // A reader can choose to tip again later. This is not a permanent stop.
    expect(refusalIsFinal(code)).toBe(false)
    const shown = phaseShown({ phase: 'failed', code, amount: one }, tipOutcome)
    expect(shown).toMatchObject({ phase: 'failed', noChargeClaim: true })
    expect(tipNote(shown)).not.toMatch(/charged|try again/i)
    expect(
      refusalWords(code, {
        amount: '$1',
        writer: 'Tomás',
        canAdd: true,
        canSetUp: true,
      })
    ).toEqual({
      words: 'This press sent nothing. Check Balance for earlier tips.',
      leave: 'Keep reading',
    })
  })

  it('TAB_NOT_ACCEPTED is refused and final for the replay, with no claim about a charge anywhere', () => {
    // A receipt accepted earlier closed unpaid, rejected or reset; a part
    // may have been paid before the closure.
    expect(CHARGE_NOT_CLAIMED.has('TAB_NOT_ACCEPTED')).toBe(true)
    expect(tipOutcome('TAB_NOT_ACCEPTED')).toBe('refused')
    expect(refusalIsFinal('TAB_NOT_ACCEPTED')).toBe(false)
    const failed = phaseAfterFailure('TAB_NOT_ACCEPTED', one)
    expect(failed).toEqual({ phase: 'failed', amount: one })
    const shown = phaseShown(
      { phase: 'failed', code: 'TAB_NOT_ACCEPTED', amount: one },
      tipOutcome
    )
    expect(shown).toEqual({ phase: 'failed', amount: one, noChargeClaim: true })
    // The shared fallback, for a surface that gives no words of its own.
    expect(tipNote(shown)).toBe('That tip did not complete.')
    expect(
      tipNote({
        phase: 'failed',
        amount: one,
        noChargeClaim: true,
        final: 'mismatch',
      })
    ).not.toContain('charged')
    // The reader's words.
    const words = refusalWords('TAB_NOT_ACCEPTED', {
      amount: '$1',
      writer: 'Tomás',
      canAdd: true,
      canSetUp: true,
    })
    expect(words.words).toBe('That tip did not complete.')
    expect(words.words).not.toContain('charged')
    // Any other refusal keeps its promise.
    expect(
      tipNote(
        phaseShown(
          { phase: 'failed', code: 'TAB_DAILY_LIMIT', amount: one },
          tipOutcome
        )
      )
    ).toBe('That tip did not go through. You were not charged.')
  })

  it('OUTCOME_LOST ends the tip, and says neither that it was sent nor that it was not', () => {
    expect(tipOutcome('OUTCOME_LOST')).toBe('refused')
    expect(refusalIsFinal('OUTCOME_LOST')).toBe(false)
    const shown = phaseShown(
      { phase: 'failed', code: 'OUTCOME_LOST', amount: one },
      tipOutcome
    )
    expect(shown).toEqual({
      ...{ phase: 'failed', amount: one },
      ...{ noChargeClaim: true, lost: true },
    })
    expect(tipNote(shown)).toBe(TIP_LOST_WORDS)
    const words = refusalWords('OUTCOME_LOST', {
      ...{ amount: '$1', writer: 'Tomás', canAdd: true, canSetUp: true },
    })
    expect(words).toEqual({ words: TIP_LOST_WORDS, again: 'Tip' })
    // One text at each place that has a copy of it.
    expect(TIP_LOST_WORDS).toBe('We can’t tell whether this tip was sent.')
    expect(LOST_TIP).toBe(TIP_LOST_WORDS)
    // A tip of an earlier page load, beside a button for a new one.
    expect(EARLIER_LOST).toBe(
      'We can’t tell whether your earlier tip was sent.'
    )
  })

  it('EARLIER_TIP_SENT ends the press, which signed nothing, and the bar speaks of the earlier tip alone', () => {
    // With no row it would read as not known, and the bar would check for good.
    expect(tipOutcome('EARLIER_TIP_SENT')).toBe('refused')
    expect(refusalIsFinal('EARLIER_TIP_SENT')).toBe(false)
    const facts = {
      amount: '$1',
      writer: 'Tomás',
      canAdd: true,
      canSetUp: true,
    }
    expect(refusalWords('EARLIER_TIP_SENT', facts)).toEqual({
      words: 'Your earlier tip was sent.',
      leave: 'Keep reading',
    })
  })

  it('a duplicate reference is not known until its receipt is read', () => {
    // The server returns an exact repeat as a success; this code means a
    // receipt exists for the reference and differs from this submit.
    expect(tipOutcome('TAB_DUPLICATE_REFERENCE')).toBe('unknown')
    expect(phaseAfterFailure('TAB_DUPLICATE_REFERENCE', one).phase).toBe(
      'checking'
    )
  })

  it('a signed tip with no answer is not known', () => {
    expect(tipOutcome('UNCONFIRMED')).toBe('unknown')
  })

  it('not known keeps the request it waits on, so the same request ends it', () => {
    expect(phaseAfterFailure('UNCONFIRMED', one, 'r-1')).toEqual({
      phase: 'checking',
      amount: one,
      requestId: 'r-1',
    })
  })

  it.each([
    ['UNREACHABLE', 'the prepare was not reached, so nothing was signed'],
    [
      'TAB_RETRY_EXHAUSTED',
      'two fresh prepares asked for; any earlier submit was refused',
    ],
    ['NOT_SENT', 'the send threw before the submit was called'],
    [
      'EXPIRED_CONFIRMED',
      'the server answered: not accepted, and its window has ended',
    ],
  ])('%s is refused: %s', (code) => {
    expect(tipOutcome(code)).toBe('refused')
  })

  it.each([
    ['ERROR', 'a throw in the send can come after the submit left'],
    ['EXPIRED', 'missing from the newest receipts is no proof it was refused'],
    [
      'UNAUTHENTICATED',
      'the server checks the session before it looks for an earlier submit',
    ],
  ])('%s stays not known: %s', (code) => {
    expect(tipOutcome(code)).toBe('unknown')
    const state = phaseAfterFailure(code, one)
    expect(state.phase).toBe('checking')
    // Never "not charged" for it.
    expect(tipNote(state)).toBeNull()
  })

  it.each([
    'STOPPED_wrong_tab',
    'STOPPED_wrong_reader',
    'STOPPED_malformed',
    'STOPPED_inconsistent',
    'STOPPED_pair_full',
    'STOPPED_above_limit',
    'STOPPED_below_limit',
    'STOPPED_key_missing',
    'STOPPED_key_unusable',
    'STOPPED_ledger_mismatch',
  ])('%s stopped before signing: refused', (code) => {
    expect(tipOutcome(code)).toBe('refused')
  })

  it('a code with no row is not known, never "not charged" on a guess', () => {
    expect(tipOutcome('SOMETHING_NEW')).toBe('unknown')
    expect(tipOutcome('constructor')).toBe('unknown')
    expect(tipOutcome('TAB_SOMETHING_NEW')).toBe('unknown')
    expect(tipOutcome('STOPPED_something_new')).toBe('unknown')
  })
})

describe('the control after a failure', () => {
  it('a refusal says the money is back and offers Try again', () => {
    const state = phaseAfterFailure('TAB_OVER_KEY_LIMIT', one)
    expect(state.phase).toBe('failed')
    expect(tipNote(state)).toBe(
      'That tip did not go through. You were not charged.'
    )
    expect(tipButtonLabel(state, one, 'article')).toBe('Try again: tip $1')
  })

  it('not known: "Checking this tip", no promise about money, no Try again', () => {
    const state = phaseAfterFailure('UNCONFIRMED', one)
    expect(state.phase).toBe('checking')
    expect(tipNote(state)).toBeNull()
    expect(tipButtonLabel(state, one, 'article')).toBe('Checking this tip $1')
  })

  const intent = { cents: 100, writer: 'w-mara', target: 'a-twenty-grams' }
  const receipt = (over: Partial<AcceptedReceipt> = {}): AcceptedReceipt => ({
    amount: one,
    writer: 'w-mara',
    target: 'a-twenty-grams',
    writerName: 'Mara',
    targetLabel: '“Twenty grams”',
    ...over,
  })

  it('the reply lost after acceptance: Checking, then Sent once the receipt matches', () => {
    // The first answer was lost: not known.
    expect(phaseAfterFailure('UNCONFIRMED', one).phase).toBe('checking')
    // The same request again; the server has a receipt for the reference.
    expect(phaseAfterFailure('TAB_DUPLICATE_REFERENCE', one).phase).toBe(
      'checking'
    )
    // The page reads that receipt: the same amount, writer and article.
    const after = phaseAfterReceipt(intent, receipt())
    expect(after).toEqual({ phase: 'sent', amount: one })
    expect(tipNote(after)).toBeNull()
    expect(tipButtonLabel(after, one, 'article')).toBe('Sent $1')
  })

  it('a receipt that differs is found, never Sent, and says what it was', () => {
    const two = { cents: 200, display: '$2.00', short: '$2' }
    const found = phaseAfterReceipt(intent, receipt({ amount: two }))
    expect(found.phase).toBe('found')
    expect(tipButtonLabel(found, one, 'article', 'Mara Ito')).not.toMatch(
      /Sent/
    )
    expect(tipNote(found)).toBe(
      'Previous tip found: $2 to Mara, for “Twenty grams”. Nothing more was sent.'
    )
    // Another writer or another line: the note names what the receipt says.
    const elsewhere = phaseAfterReceipt(
      intent,
      receipt({
        writer: 'w-theo',
        writerName: 'Theo',
        target: 'a-other',
        targetLabel: null,
      })
    )
    expect(elsewhere.phase).toBe('found')
    expect(tipNote(elsewhere)).toBe(
      'Previous tip found: $1 to Theo. Nothing more was sent.'
    )
  })
})
