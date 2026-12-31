// @vitest-environment happy-dom
// The logic under the tip bar: the tip machine, the send queue, figures, limits and intents.
import { describe, expect, it, vi } from 'vitest'
import { onJob, tapOnce } from '@/lib/payments/tip-machine'
import { createSendQueue } from '@/lib/payments/send-queue'
import { createOutbox, type OutboxEntry } from '@/lib/payments/outbox'
import { installWebLocks } from '../browser/webLocks'
import { sendBalanceTip } from '@/lib/payments/tip'
import { formatMoney, tipAmount } from '@/lib/payments/money'
import {
  effectiveChoice,
  tipBlocked,
  publicChoices,
  tipChoices,
  type PublicTerms,
} from '@/lib/payments/views'
import { TAB_REFUSAL_CODES } from '@/lib/payments/failures'
import { tipOutcome } from '@/components/read/tipOutcome'
import { roundCents, writerShareCents } from '@/convex/lib/authorEarnings'
import {
  DEFAULT_TAB_DAILY_LIMIT_CENTS,
  DEFAULT_TAB_TIP_MAX_CENTS,
} from '@/convex/lib/chain/tabLedger'
import {
  amountWithin,
  saveIntent,
  takeIntent,
  tipIntent,
} from '@/components/read/signInIntent'
import { cleanups } from '@/shell/signOut/read'
// happy-dom has no Web Locks; the send queue needs one.
installWebLocks()

const check = { online: true, available: tipAmount(10_000), unavailable: null }

describe('rule 1: how a press is identified', () => {
  it('a second tap in the same tick, while sending or just sent, is ignored', () => {
    const phases = {}
    expect(tapOnce(phases, 'c', 100, check, 'r1').send).toBe(true)
    expect(tapOnce(phases, 'c', 100, check, 'r2').send).toBe(false)
    const sent = onJob(
      { phase: 'sending', requestId: 'r1', amount: tipAmount(100) },
      { status: 'sent' }
    )
    expect(tapOnce({ c: sent }, 'c', 100, check, 'r3').send).toBe(false)
  })

  it('after a confirmed refusal a press is a new tip with a new request id', () => {
    const failed = onJob(
      { phase: 'sending', requestId: 'r1', amount: tipAmount(100) },
      { status: 'failed', code: 'TAB_DAILY_LIMIT' }
    )
    // A confirmed refusal: a press is a new tip.
    expect(tipOutcome('TAB_DAILY_LIMIT')).toBe('refused')
    const next = tapOnce({ c: failed }, 'c', 100, check, 'r2')
    expect(next.send).toBe(true)
    expect(next.phase).toMatchObject({ phase: 'sending', requestId: 'r2' })
  })

  it('a lost submit response resends the same signed voucher, never a new one', async () => {
    const submits: unknown[] = []
    let calls = 0
    let saved: unknown
    const outcome = await sendBalanceTip(
      {
        requestId: 'r1',
        userId: 'u',
        articleId: 'a',
        passage: null,
        amountCents: 100,
        estimate: '1',
        createdAt: 0,
        meta: { articleTitle: 't', writerName: 'w', href: null },
      },
      1,
      {
        prepareTip: vi.fn(async () => ({ prepareId: 'p1' }) as never),
        sign: vi.fn(
          async () => ({ kind: 'ok', submit: { signature: 'sig-1' } }) as never
        ),
        submitTip: vi.fn(async (args) => {
          expect(args).toBe(saved)
          submits.push(args)
          if (calls++ === 0) throw new Error('network')
          return {
            receiptId: 'x',
            receipt: { amount: '1' },
            voucher: { writer: 'w' },
            alreadyAccepted: true,
          } as never
        }),
        commit: vi.fn(async () => {}),
        newRequestId: () => 'r-new',
        saveSubmit: (_requestId, signed) => {
          saved = signed
          return true
        },
        renameRequest: () => {},
        sleep: async () => {},
      }
    )
    expect(outcome.kind).toBe('accepted')
    expect(submits).toHaveLength(2)
    expect(submits[0]).toBe(submits[1])
  })
})

function queueWith(send: () => Promise<unknown>, entry: OutboxEntry) {
  const outbox = createOutbox(null)
  outbox.put(entry)
  const reports: { requestId: string; job: unknown }[] = []
  const queue = createSendQueue(
    { userId: 'u', readerAddress: 'G1' },
    {
      context: () => ({
        binding: { userId: 'u', readerAddress: 'G1' },
        signer: { scope: { readerAddress: 'G1' }, send: send as never },
        keyId: 1,
      }),
      outbox,
      convex: { prepareTip: vi.fn(), submitTip: vi.fn() } as never,
      newRequestId: () => 'r-new',
      report: (requestId, job) => void reports.push({ requestId, job }),
    }
  )
  return { outbox, queue, reports }
}
const ENTRY: OutboxEntry = {
  requestId: 'r1',
  userId: 'u',
  articleId: 'a',
  passage: null,
  amountCents: 100,
  estimate: '1',
  createdAt: Date.now(),
  meta: { articleTitle: 't', writerName: 'w', href: null },
}

describe('rule 3: what the reader is told after each outcome', () => {
  it('"already accepted" (TAB_DUPLICATE_REFERENCE) is checked, never "not charged"', async () => {
    const withSubmit = { ...ENTRY, submit: { signature: 's' } as never }
    const { queue, reports, outbox } = queueWith(
      async () => ({
        kind: 'refused',
        code: 'TAB_DUPLICATE_REFERENCE',
        message: 'This tip was already accepted.',
      }),
      withSubmit
    )
    queue.enqueue(withSubmit)
    await queue.idle()
    expect(reports.at(-1)?.job).toEqual({ status: 'checking' })
    // Kept for the server's answer for its request id.
    expect(outbox.list('u')).toHaveLength(1)
    // A receipt exists for the reference: read before anything is said.
    expect(tipOutcome('TAB_DUPLICATE_REFERENCE')).toBe('unknown')
  })

  it('UNCONFIRMED keeps the signed tip for resume, and is not known yet', async () => {
    const withSubmit = { ...ENTRY, submit: { signature: 's' } as never }
    const { queue, reports, outbox } = queueWith(async () => {
      throw new Error('boom')
    }, withSubmit)
    for (let i = 0; i < 3; i++) {
      queue.enqueue(withSubmit)
      await queue.idle()
    }
    expect(reports.at(-1)?.job).toEqual({ status: 'checking' })
    // The signed submit is still there: it may yet be accepted.
    expect(outbox.list('u')[0]?.submit).toBeDefined()
    expect(tipOutcome('UNCONFIRMED')).toBe('unknown')
  })

  it('names an outcome for every server refusal code, and never guesses', () => {
    for (const code of TAB_REFUSAL_CODES)
      expect(tipOutcome(code), code).toBe(
        code === 'TAB_DUPLICATE_REFERENCE' ? 'unknown' : 'refused'
      )
    // Proof that it never left, or that it can no longer be accepted.
    for (const code of [
      'NOT_SENT',
      'EXPIRED_CONFIRMED',
      'UNREACHABLE',
      'STOPPED_key_missing',
      'TAB_RETRY_EXHAUSTED',
      'TAB_NOT_ACCEPTED',
      // Nobody can tell, and it cannot be accepted any more.
      'OUTCOME_LOST',
    ])
      expect(tipOutcome(code), code).toBe('refused')
    // A throw or a missing receipt proves nothing: not known.
    for (const code of ['UNCONFIRMED', 'ERROR', 'EXPIRED'])
      expect(tipOutcome(code), code).toBe('unknown')
    expect(tipOutcome('SOMETHING_NEW')).toBe('unknown')
    // A new server code reads as not known until it has its own row.
    expect(tipOutcome('TAB_SOMETHING_NEW')).toBe('unknown')
  })
})

describe("rule 3, the money layer's half: a tip being checked reaches Sent", () => {
  it('a "sent" job for a control in a not-known failure makes it Sent', () => {
    const failed = onJob(
      { phase: 'sending', requestId: 'r1', amount: tipAmount(100) },
      { status: 'failed', code: 'UNCONFIRMED' }
    )
    expect(tipOutcome('UNCONFIRMED')).toBe('unknown')
    expect(onJob(failed, { status: 'sent' })).toMatchObject({
      phase: 'sent',
      requestId: 'r1',
    })
  })
})

describe('rule 4: figures and limits', () => {
  it('a $1.00 tip splits $0.975 and $0.025, written exactly', () => {
    const share = writerShareCents(100)
    expect(formatMoney(share)).toBe('$0.975')
    expect(formatMoney(roundCents(100 - share))).toBe('$0.025')
  })

  it('every whole-cent tip to $50 splits into parts that add to the whole', () => {
    const bad: number[] = []
    for (let cents = 1; cents <= 5000; cents++) {
      const share = writerShareCents(cents)
      const fee = roundCents(cents - share)
      const back =
        Number(formatMoney(share).slice(1)) + Number(formatMoney(fee).slice(1))
      if (
        Math.abs(back * 100 - cents) > 1e-6 ||
        Math.abs(fee - cents * 0.025) > 1e-6
      )
        bad.push(cents)
    }
    expect(bad).toEqual([])
  })

  it('tip amounts are exact, with no "≈"; a converted balance has one', () => {
    expect(tipAmount(100).display).toBe('$1.00')
    expect(formatMoney(100, { short: true })).toBe('$1')
    expect(formatMoney(1840.7, { converted: true })).toBe('≈ $18.40')
  })

  it('defaults are $5 a tip and $20 a day, and no offered amount passes them', () => {
    expect(DEFAULT_TAB_TIP_MAX_CENTS).toBe(500)
    expect(DEFAULT_TAB_DAILY_LIMIT_CENTS).toBe(2000)
    const terms = {
      perTipCents: 10_000,
      minTipCents: 10,
      quickTipMaxCents: 500,
      defaultTipCents: 100,
      priceUsd: 0.1,
    } as NonNullable<PublicTerms>
    expect(Math.max(...publicChoices(terms))).toBeLessThanOrEqual(500)
    const today = tipChoices({
      minCents: 10,
      perTipCents: 500,
      dailyLeftCents: 150,
      spendableCents: 10_000,
    })
    expect(Math.max(...today.amounts)).toBeLessThanOrEqual(150)
    // "Other" above every limit states the largest that fits, never more.
    expect(effectiveChoice(750, [100, 200, 300, 500])).toBe(500)
    expect(effectiveChoice(5000, today.amounts)).toBeLessThanOrEqual(150)
  })
})

describe('rule 2: a kept intent', () => {
  it('is cleared on sign-out, so the next account in the tab inherits nothing', async () => {
    sessionStorage.clear()
    const intent = tipIntent({
      path: '/tomas/ledger',
      articleId: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
      passage: { text: 'A line.', startOffset: 10, endOffset: 17 },
      amount: { cents: 100, display: '$1.00', short: '$1' },
      writer: 'Tomás Reyes',
    })!
    expect(saveIntent(intent)).toBe(true)
    for (const cleanup of cleanups) await cleanup.run({ unfinished: [] })
    expect(takeIntent('tip', '/tomas/ledger', 'u1')).toBeNull()
  })

  it('a ceiling below every choice leaves none chosen, and the tray asks', () => {
    const ladder = [100, 200, 300, 500]
    expect(amountWithin(50, ladder)).toBeNull()
    expect(amountWithin(250, ladder)).toBe(200)
    expect(amountWithin(500, ladder)).toBe(500)
    // The bar then hands the ceiling itself over: never raised.
    expect(effectiveChoice(50, ladder)).toBeNull()
    expect(tipBlocked(null, ladder, null)).toBe('choose')
  })
})
