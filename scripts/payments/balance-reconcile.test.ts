/**
 * The rules of lib/payments/reconcile.ts and the control's phases for a tip
 * not known yet (lib/payments/tip-machine.ts): only the server's answer for
 * the request ends it; Sent only when the receipt is this tip; refused only
 * when confirmed; a press while checking sends nothing.
 */
import { describe, expect, it } from 'vitest'
import { tipAmount } from '../../lib/payments/money'
import { OUTBOX_TTL_MS, type OutboxEntry } from '../../lib/payments/outbox'
import {
  EXPIRED_CONFIRMED,
  SERVER_WINDOW_MS,
  conclude,
  entriesToCheck,
  receiptMatches,
  type AcceptedFacts,
} from '../../lib/payments/reconcile'
import { onJob, onTap, tipLabel } from '../../lib/payments/tip-machine'
import type { TipPhase } from '../../lib/payments/types'
import { tipOutcome } from '../../system/money/tipOutcome'

const NOW = 1_800_000_000_000
const entry = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: 'r1',
  userId: 'u',
  articleId: 'a1',
  passage: { text: 'Line', startOffset: 4, endOffset: 8 },
  amountCents: 100,
  estimate: '1',
  createdAt: NOW - 1000,
  meta: { articleTitle: 'Twenty grams', writerName: 'Mara', href: null },
  ...over,
})
const facts = (over: Partial<AcceptedFacts> = {}): AcceptedFacts => ({
  receiptId: 'rc1',
  articleId: 'a1',
  amountCents: 100,
  passage: { startOffset: 4, endOffset: 8 },
  writerName: 'Mara',
  articleTitle: 'Twenty grams',
  ...over,
})
const SIGNED = { signature: 's' } as never

describe('which entries are asked about', () => {
  it('asks about signed, old and listed entries, not a fresh unsigned one', () => {
    const fresh = entry({ requestId: 'fresh' })
    const signed = entry({ requestId: 'signed', submit: SIGNED })
    const old = entry({ requestId: 'old', createdAt: NOW - OUTBOX_TTL_MS - 1 })
    const listed = entry({ requestId: 'listed' })
    expect(
      entriesToCheck(
        [fresh, signed, old, listed],
        new Set(['listed']),
        NOW
      ).map((e) => e.requestId)
    ).toEqual(['signed', 'old', 'listed'])
  })
})

describe('what an answer ends', () => {
  it('Sent, with its receipt, when the receipt is this tip', () => {
    expect(
      conclude(
        entry(),
        { requestId: 'r1', state: 'accepted', receipt: facts() },
        NOW
      )
    ).toEqual({ requestId: 'r1', job: { status: 'sent', receiptId: 'rc1' } })
  })

  it('"found" with the receipt’s own facts when it differs in amount, article or line', () => {
    for (const other of [
      facts({ amountCents: 200 }),
      facts({ articleId: 'a2' }),
      facts({ passage: null }),
      facts({ passage: { startOffset: 5, endOffset: 8 } }),
    ]) {
      expect(receiptMatches(entry(), other)).toBe(false)
      const ended = conclude(
        entry(),
        { requestId: 'r1', state: 'accepted', receipt: other },
        NOW
      )
      expect(ended?.job.status).toBe('found')
    }
    const found = conclude(
      entry(),
      {
        requestId: 'r1',
        state: 'accepted',
        receipt: facts({ amountCents: 200, passage: null }),
      },
      NOW
    )
    expect(found?.job).toEqual({
      status: 'found',
      receipt: {
        amount: tipAmount(200),
        writerName: 'Mara',
        targetLabel: '“Twenty grams”',
      },
    })
  })

  it('an article tip matches only an article receipt', () => {
    expect(
      receiptMatches(entry({ passage: null }), facts({ passage: null }))
    ).toBe(true)
    expect(receiptMatches(entry({ passage: null }), facts())).toBe(false)
  })

  it('a confirmed refusal only on "closed", or with nothing prepared after the server window', () => {
    expect(
      conclude(entry(), { requestId: 'r1', state: 'closed' }, NOW)?.job
    ).toEqual({
      status: 'failed',
      code: EXPIRED_CONFIRMED,
    })
    expect(tipOutcome(EXPIRED_CONFIRMED)).toBe('refused')
    // Nothing prepared yet: a prepare may still be on its way.
    expect(
      conclude(entry(), { requestId: 'r1', state: 'none' }, NOW)
    ).toBeNull()
    const late = entry({ createdAt: NOW - SERVER_WINDOW_MS - 1 })
    expect(
      conclude(late, { requestId: 'r1', state: 'none' }, NOW)?.job
    ).toEqual({
      status: 'failed',
      code: EXPIRED_CONFIRMED,
    })
  })

  it('keeps the entry on "open", "unknown", no answer or another id’s answer', () => {
    expect(
      conclude(entry(), { requestId: 'r1', state: 'open' }, NOW)
    ).toBeNull()
    expect(
      conclude(entry(), { requestId: 'r1', state: 'unknown' }, NOW)
    ).toBeNull()
    expect(conclude(entry(), undefined, NOW)).toBeNull()
    expect(
      conclude(entry(), { requestId: 'r2', state: 'closed' }, NOW)
    ).toBeNull()
    // A receipt with no amount cannot be named: still not known.
    expect(
      conclude(
        entry(),
        {
          requestId: 'r1',
          state: 'accepted',
          receipt: facts({ amountCents: null, articleId: 'a2' }),
        },
        NOW
      )
    ).toBeNull()
  })
})

describe('the control while a tip is not known', () => {
  const sending: TipPhase = {
    phase: 'sending',
    requestId: 'r1',
    amount: tipAmount(100),
  }
  const ready = { online: true, available: tipAmount(1000), unavailable: null }

  it('moves sending to checking on a lost answer or a code that is not a refusal', () => {
    for (const job of [
      { status: 'checking' as const },
      { status: 'failed' as const, code: 'UNCONFIRMED' },
      { status: 'failed' as const, code: 'TAB_DUPLICATE_REFERENCE' },
      { status: 'failed' as const, code: 'ERROR' },
      { status: 'failed' as const, code: 'SOMETHING_NEW' },
    ])
      expect(onJob(sending, job)).toEqual({
        phase: 'checking',
        requestId: 'r1',
        amount: tipAmount(100),
      })
  })

  it('takes no press while checking: nothing new is sent', () => {
    const checking = onJob(sending, { status: 'checking' })
    expect(onTap(checking, 100, ready, 'r2')).toEqual({
      send: false,
      phase: checking,
    })
    expect(tipLabel(checking, tipAmount(100), false)).toBe(
      'Checking your tip $1'
    )
    // A resend of the same request keeps it checking.
    expect(onJob(checking, { status: 'sending' })).toBe(checking)
  })

  it('ends checking by its request: sent, found, or a confirmed refusal', () => {
    const checking = onJob(sending, { status: 'checking' })
    expect(onJob(checking, { status: 'sent', receiptId: 'rc1' })).toEqual({
      phase: 'sent',
      requestId: 'r1',
      amount: tipAmount(100),
    })
    const receipt = {
      amount: tipAmount(200),
      writerName: 'Mara',
      targetLabel: null,
    }
    expect(onJob(checking, { status: 'found', receipt })).toEqual({
      phase: 'found',
      receipt,
    })
    expect(
      onJob(checking, { status: 'failed', code: EXPIRED_CONFIRMED })
    ).toEqual({
      phase: 'failed',
      code: EXPIRED_CONFIRMED,
      amount: tipAmount(100),
    })
    // A later not-known code does not end it.
    expect(onJob(checking, { status: 'failed', code: 'ERROR' })).toBe(checking)
  })

  it('after "found" a press is a new tip, with the usual button', () => {
    const found: TipPhase = {
      phase: 'found',
      receipt: {
        amount: tipAmount(200),
        writerName: 'Mara',
        targetLabel: null,
      },
    }
    expect(onTap(found, 100, ready, 'r3').send).toBe(true)
    expect(tipLabel(found, tipAmount(100), true)).toBe('Tip this line $1')
  })
})
