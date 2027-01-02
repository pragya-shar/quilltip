/**
 * The bar's words for a refused tip (components/read/refusalWords.ts), one
 * row for each code: the sentence, and the one thing its button does. A code
 * that is confirmed as refused stands in exactly one of the lists here, so a
 * new one cannot come without a sentence somebody read.
 */
import { describe, expect, it } from 'vitest'
import { refusalWords } from '@/components/read/refusalWords'
import { CHARGE_NOT_CLAIMED } from '@/system/money/tipNote'
import { TIP_OUTCOMES, tipOutcome } from '@/system/money/tipOutcome'

const facts = {
  amount: '$1',
  writer: 'Tomás',
  canAdd: true,
  canSetUp: true,
}
const KEEP = { leave: 'Keep reading' }
const ANOTHER = { leave: 'Choose another amount' }
/** The button keeps Try again. */
const AGAIN = {}

/** [codes, the reason, the button] */
const ROWS: [string[], string, object][] = [
  [
    ['TAB_GIFT_TOPPING_UP'],
    'This tip can’t be sent with practice money right now.',
    KEEP,
  ],
  [['TAB_DAILY_LIMIT'], 'You have reached today’s tipping limit.', KEEP],
  [['TAB_ABOVE_TIP_MAX'], '$1 is above your limit.', ANOTHER],
  [['TAB_BELOW_MINIMUM'], '$1 is too small to send.', ANOTHER],
  [
    [
      'TAB_KEY_UNKNOWN',
      'TAB_KEY_REVOKED',
      'TAB_KEY_UNPROTECTED',
      'STOPPED_key_missing',
      'STOPPED_key_unusable',
      'STOPPED_ledger_mismatch',
    ],
    'This device needs to be set up to tip again.',
    { leave: 'Set it up', way: 'set-up' },
  ],
  [
    ['TAB_PAGE_OLD'],
    'This page is out of date. Load it again to tip.',
    { leave: 'Reload', way: 'reload' },
  ],
  [
    ['TAB_KEY_EXPIRED'],
    'This device needs to be set up to tip again.',
    { leave: 'Set it up', way: 'renew' },
  ],
  [
    ['TAB_OVER_KEY_LIMIT'],
    '$1 is above your limit.',
    { leave: 'Set it up', way: 'limit' },
  ],
  [['TAB_CLOSING'], 'Your balance is closing.', KEEP],
  [['TAB_READER_UNVERIFIED'], 'Your account is not ready to tip yet.', KEEP],
  [
    [
      'TAB_WRITER_UNVERIFIED',
      'TAB_ARTICLE_HAS_SPLITS',
      'TAB_ARTICLE_NOT_REGISTERED',
      'TAB_ARTICLE_UNKNOWN',
    ],
    'Tomás cannot take tips here right now.',
    KEEP,
  ],
  [['TAB_SELF_TIP'], 'This is your own article.', KEEP],
  [['TAB_PRICE_UNAVAILABLE'], 'There is no dollar price right now.', AGAIN],
  [
    ['STOPPED_above_limit', 'STOPPED_below_limit'],
    'The price moved before your tip was sent.',
    AGAIN,
  ],
  [['EXPIRED_CONFIRMED'], 'Not sent.', { again: 'Tip' }],
  [
    [
      'TAB_PREPARE_EXPIRED',
      'TAB_PREPARE_NOT_FOUND',
      'TAB_STALE_PREPARE',
      'TAB_RETRY_EXHAUSTED',
    ],
    'Your tip took too long to send.',
    AGAIN,
  ],
  [
    [
      'TAB_RECONCILE_PENDING',
      'TAB_ACCEPTOR_UNAVAILABLE',
      'TAB_CHAIN_STATE_UNKNOWN',
      'TAB_NOT_READY',
    ],
    'Tipping is busy right now.',
    AGAIN,
  ],
]

/** An earlier tip decides or was sent, part of one may have been paid, or
 * nobody can tell any more: nothing is said about a charge. */
const NO_CLAIM: [string[], string, object][] = [
  [
    ['NOT_SENT', 'UNREACHABLE', 'TAB_READER_CHANGED'],
    'This press sent nothing. Check Balance for earlier tips.',
    KEEP,
  ],
  [
    ['TAB_FIRST_TIP_HELD', 'HOLD_LIVE'],
    'Your first tip is still on its way.',
    KEEP,
  ],
  [['TAB_TIP_PENDING'], 'Checking your earlier tip for this.', KEEP],
  [
    ['WORDS_CHANGED'],
    'This page is out of date. Load it again to tip.',
    { leave: 'Reload', way: 'reload' },
  ],
  [['EARLIER_TIP_SENT'], 'Your earlier tip was sent.', KEEP],
  [['TAB_NOT_ACCEPTED'], 'That tip did not complete.', AGAIN],
  [
    ['OUTCOME_LOST'],
    'We can’t tell whether this tip was sent.',
    { again: 'Tip' },
  ],
]

/** Refused, with no reason a reader could act on. */
const GENERAL = [
  'TAB_INVALID_AMOUNT',
  'TAB_KEY_ALREADY_REGISTERED',
  'TAB_WRITER_REQUIRED',
  'TAB_VOUCHER_INCOMPLETE',
  'TAB_PAGE_REQUIRED',
  'TAB_NO_WITHDRAWAL',
  'TAB_ACCEPTOR_MISMATCH',
  'TAB_CONTRACT_MISMATCH',
  'TAB_EPOCH_CURRENT',
  'TAB_CONFIG_INVALID',
  'TAB_ACCOUNT_OTHER_USER',
  'TAB_INVALID_SIGNATURE',
  'TAB_RECEIPT_MISMATCH',
  'STOPPED_wrong_tab',
  'STOPPED_wrong_reader',
  'STOPPED_malformed',
  'STOPPED_inconsistent',
  'STOPPED_pair_full',
  'STOPPED_wrong_writer',
  'STOPPED_price_out_of_bounds',
  'STOPPED_wrong_token',
  'STOPPED_wrong_key',
  'STOPPED_wrong_article',
]

/** Their sentence is not settled, so none is written down here. The rules
 * for every refusal below hold for them too. */
const OPEN = [
  'TAB_OVER_BALANCE',
  'TAB_OVER_GIFT',
  'TAB_RECEIPT_CAP',
  'TAB_PAIR_CLOSED',
  'TAB_NO_ACCOUNT',
  'TAB_CLOSED',
]

/** Answers about the press, not about the tip: the payment code ends that
 * press by itself (lib/payments/send-queue.ts). They have no row, so a tip
 * that was signed goes on being checked and is never called "not charged". */
const NO_ROW = [
  'TAB_ANOTHER_PRESS',
  'TAB_OLD_ID',
  'TAB_TIP_CROSSED',
  'TAB_WORDS_CHANGED',
]

const codesOf = (rows: typeof ROWS) => rows.flatMap(([codes]) => codes)
const NO_CHARGE = ' You were not charged.'

describe('the words of each refusal', () => {
  for (const [codes, reason, button] of ROWS)
    it.each(codes)(`%s: ${reason}`, (code) => {
      expect(refusalWords(code, facts)).toEqual({
        words: reason + NO_CHARGE,
        ...button,
      })
    })

  for (const [codes, reason, button] of NO_CLAIM)
    it.each(codes)(`%s: ${reason} Nothing about a charge`, (code) => {
      expect(refusalWords(code, facts)).toEqual({ words: reason, ...button })
    })

  it.each(GENERAL)('%s: the general sentence', (code) => {
    expect(refusalWords(code, facts)).toEqual({
      words: 'That tip did not go through.' + NO_CHARGE,
    })
  })

  it('a device whose set-up is no sheet here offers none', () => {
    const rows = ROWS.filter(
      ([, , b]) => 'leave' in b && b.leave === 'Set it up'
    )
    expect(codesOf(rows)).toHaveLength(8)
    for (const [codes, reason] of rows)
      for (const code of codes)
        expect(refusalWords(code, { ...facts, canSetUp: false }), code).toEqual(
          {
            words: reason + NO_CHARGE,
            // A smaller tip can still go under the approval as it is.
            ...(code === 'TAB_OVER_KEY_LIMIT' ? ANOTHER : KEEP),
          }
        )
  })
})

describe('every refusal', () => {
  const refused = Object.keys(TIP_OUTCOMES).filter(
    (code) => tipOutcome(code) === 'refused'
  )
  const listed = [...codesOf(ROWS), ...codesOf(NO_CLAIM), ...GENERAL, ...OPEN]

  it('stands in one list, once', () => {
    // A hold's own refusal has no row among the outcomes of a tip.
    expect([...refused, 'HOLD_LIVE'].sort()).toEqual([...listed].sort())
  })

  it.each(NO_ROW)('%s has no row, on purpose', (code) => {
    expect(TIP_OUTCOMES).not.toHaveProperty(code)
    expect(tipOutcome(code)).toBe('unknown')
  })

  for (const canAdd of [true, false])
    for (const canSetUp of [true, false])
      it(`keeps the shared rules (${canAdd ? 'can' : 'cannot'} add money, ${canSetUp ? 'can' : 'cannot'} set this device up)`, () => {
        for (const code of listed) {
          const said = refusalWords(code, { ...facts, canAdd, canSetUp })
          // Whether a charge is ruled out: only the codes above say nothing.
          const silent = codesOf(NO_CLAIM).includes(code)
          expect(said.words.endsWith(NO_CHARGE), code).toBe(!silent)
          if (CHARGE_NOT_CLAIMED.has(code)) expect(silent, code).toBe(true)
          // A button opens a sheet only where this reader has one.
          if (!canAdd) expect(said.way, code).not.toBe('add-money')
          if (!canSetUp)
            expect(['set-up', 'renew', 'limit'], code).not.toContain(said.way)
          // It leaves the refusal or tries again, never both.
          expect(!!said.leave && !!said.again, code).toBe(false)
          expect(said.words, code).not.toMatch(
            /\b(tab|pocket|voucher|settle|deposit|contract|ledger|gas|mint|nft|token)\b/i
          )
        }
      })
})
