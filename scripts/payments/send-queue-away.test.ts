// @vitest-environment happy-dom
/**
 * The send queue while its page looks at the session again, or once the
 * reader's balance takes no tips (rule 8 of `lib/payments/send-queue.ts`):
 * what one queue asks for, says and keeps at each moment. The whole page is in
 * `reader-away-and-back.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createOutbox,
  type Outbox,
  type OutboxEntry,
} from '../../lib/payments/outbox'
import {
  createSendQueue,
  type Away,
  type QueueSigner,
  type SendQueue,
} from '../../lib/payments/send-queue'
import type { JobStatus } from '../../lib/payments/tip-machine'

const READER = { userId: 'reader', readerAddress: 'GREADER' }
const NO_ANSWER_MS = 15_000

/** Who is here, as the page tells the queue. */
let here: 'yes' | Away
const listens = new Set<() => void>()
const now = (who: typeof here) => {
  here = who
  for (const look of [...listens]) look()
}
/** What was asked for, in order. */
let calls: string[]
/** What holds each call back: answered when the case says so. */
let answers: Record<'prepare' | 'submit', (() => void)[]>
let held: Set<'prepare' | 'submit'>
let locked: () => void
/** What happens as this browser reads its key, before the prepare. */
let read: () => void
/** What happens as the voucher is to be signed. */
let signs: () => void
/** What happens once the voucher is saved, right before it leaves. */
let signed: () => void
/** Whether this page load may still send its tips. */
let mine: boolean
/** How often the page saw the balance close. */
let closings: number
let outbox: Outbox
let reports: [string, JobStatus][]
let queue: SendQueue

const answered = <T>(call: 'prepare' | 'submit', value: T) =>
  held.has(call)
    ? new Promise<T>((done) => answers[call].push(() => done(value)))
    : Promise.resolve(value)
const receipt = { clientRef: 'ref' } as never
const base = { keyId: 0, writer: 'GWRITER', cumulative: '0', expiresAt: 1 }
const refused = (code: string) =>
  ({ kind: 'refused', code, message: null }) as const
const signer: QueueSigner = {
  scope: { readerAddress: READER.readerAddress },
  // The order of the real flow: prepare, sign, save, submit.
  async send(entry, _key, deps) {
    try {
      read()
      let submit = entry.submit
      if (!submit) {
        const { prepareId } = (await deps.prepareTip({
          requestId: entry.requestId,
        } as never)) as { prepareId: string }
        signs()
        // What bounds the signature is saved first, or nothing is signed.
        if (!deps.noteSignBase!(base)) return refused('NOT_SENT')
        calls.push('sign')
        submit = { prepareId, receipt, signature: 'signed' } as never
        deps.saveSubmit(entry.requestId, submit!)
      }
      signed()
      await deps.submitTip(submit as never)
      return {
        kind: 'accepted',
        receiptId: 'receipt',
        amount: '1',
        writer: 'GWRITER',
        alreadyAccepted: false,
      }
    } catch (error) {
      const { data } = error as { data?: { code: string } }
      if (!data) throw error
      return refused(data.code)
    }
  },
}
const entry = (requestId: string, more: Partial<OutboxEntry> = {}) => {
  const made: OutboxEntry = {
    requestId,
    userId: READER.userId,
    articleId: 'article',
    passage: null,
    amountCents: 100,
    estimate: '1',
    createdAt: Date.now(),
    meta: { articleTitle: 'A', writerName: 'W', href: null },
    ...more,
  }
  outbox.put(made, true)
  return made
}
const stored = () => outbox.list(READER.userId).map((tip) => tip.requestId)
const passes = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  listens.clear()
  here = 'yes'
  calls = []
  answers = { prepare: [], submit: [] }
  held = new Set()
  locked = () => {}
  read = () => {}
  signs = () => {}
  signed = () => {}
  mine = true
  closings = 1
  outbox = createOutbox()
  reports = []
  queue = createSendQueue(READER, {
    context: () =>
      here === 'yes'
        ? { binding: READER, signer, keyId: 0 }
        : { binding: null, signer: null, keyId: null },
    away: () => here as Away,
    onAway: (look) => {
      listens.add(look)
      return () => void listens.delete(look)
    },
    outbox,
    convex: {
      prepareTip: (async ({ requestId }: { requestId: string }) => {
        calls.push(`prepare ${requestId}`)
        return answered('prepare', { prepareId: `p-${requestId}` })
      }) as never,
      submitTip: (async () => {
        calls.push('submit')
        return answered('submit', { status: 'ACCEPTED' })
      }) as never,
      releasePrepare: async ({ requestId, prepareId }) => {
        calls.push(`release ${prepareId ?? requestId}`)
        return true
      },
    },
    closings: () => closings,
    mine: () => mine,
    newRequestId: () => 'another',
    report: (id, job) => reports.push([id, job]),
    lock: async (_name, fn) => {
      calls.push('lock')
      locked()
      return { ran: true, value: await fn() }
    },
    locksSupported: () => true,
    noAnswerMs: NO_ANSWER_MS,
  })
})
afterEach(() => {
  queue.dispose()
  vi.useRealTimers()
})

describe('while the page asks whether its session holds', () => {
  it('a tip whose turn comes waits with nothing asked for, and then goes out once', async () => {
    now('asking')
    queue.enqueue(entry('a'))
    await passes(5_000)
    expect({ calls, reports }).toEqual({ calls: [], reports: [] })
    now('yes')
    await queue.idle()
    expect(calls).toEqual(['lock', 'prepare a', 'sign', 'submit'])
    expect(reports).toEqual([['a', { status: 'sent' }]])
    expect(listens.size).toBe(0)
  })

  it('it asks as the tip gets its lock: the prepare waits too', async () => {
    locked = () => now('asking')
    queue.enqueue(entry('a'))
    await passes(5_000)
    expect(calls).toEqual(['lock'])
    now('yes')
    await queue.idle()
    expect(calls).toEqual(['lock', 'prepare a', 'sign', 'submit'])
  })

  it('it asks as this browser reads its key: the prepare waits, and the tip goes out', async () => {
    read = () => now('asking')
    queue.enqueue(entry('a'))
    await passes(5_000)
    expect(calls).toEqual(['lock'])
    now('yes')
    await queue.idle()
    expect(calls).toEqual(['lock', 'prepare a', 'sign', 'submit'])
  })

  it('it asks as the voucher is being signed: what bounds the signature is saved, and the voucher waits', async () => {
    signs = () => now('asking')
    queue.enqueue(entry('a'))
    await passes(5_000)
    expect(calls).toEqual(['lock', 'prepare a', 'sign'])
    expect(outbox.list(READER.userId)[0]).toMatchObject({ signBase: base })
    now('yes')
    await queue.idle()
    expect(calls).toEqual(['lock', 'prepare a', 'sign', 'submit'])
    expect(reports).toEqual([['a', { status: 'sent' }]])
  })

  it('the answer to a tip that has left comes then: said once its reader is confirmed', async () => {
    held.add('submit')
    queue.enqueue(entry('a'))
    await passes(0)
    expect(calls.at(-1)).toBe('submit')
    now('asking')
    answers.submit[0]!()
    await passes(5_000)
    expect(reports).toEqual([])
    now('yes')
    await queue.idle()
    expect(reports).toEqual([['a', { status: 'sent' }]])
    expect(calls).toEqual(['lock', 'prepare a', 'sign', 'submit'])
  })

  it('a tip fails in this browser then: not sent, said once its reader is confirmed', async () => {
    signs = () => {
      now('asking')
      throw new Error('the key could not be read')
    }
    queue.enqueue(entry('a'))
    await passes(5_000)
    expect({ reports, stored: stored() }).toEqual({
      reports: [],
      stored: ['a'],
    })
    now('yes')
    await queue.idle()
    expect(reports).toEqual([['a', { status: 'failed', code: 'NOT_SENT' }]])
    expect({ calls, stored: stored() }).toEqual({
      calls: ['lock', 'prepare a'],
      stored: [],
    })
  })

  it('a queue that stops then ends its jobs: nothing is asked for or said, and the tip stays', async () => {
    now('asking')
    queue.enqueue(entry('a'))
    await passes(100)
    queue.dispose()
    let over = false
    void queue.idle().then(() => (over = true))
    await passes(100)
    expect({ over, calls, reports, stored: stored() }).toEqual({
      over: true,
      calls: [],
      reports: [],
      stored: ['a'],
    })
    expect(listens.size).toBe(0)
  })

  it('a prepare that was given up on is closed once its reader is confirmed, not before', async () => {
    held.add('prepare')
    queue.enqueue(entry('a'))
    await passes(NO_ANSWER_MS)
    expect(reports.at(-1)).toEqual([
      'a',
      { status: 'failed', code: 'NOT_SENT' },
    ])
    now('asking')
    answers.prepare[0]!()
    await passes(5_000)
    expect(calls).toEqual(['lock', 'prepare a'])
    now('yes')
    await passes(0)
    expect(calls).toEqual(['lock', 'prepare a', 'release p-a'])
  })
})

describe('a voucher that is saved, and has not left', () => {
  it('leaves in the same step while the page knows its reader', async () => {
    signed = () => void Promise.resolve().then(() => calls.push('a step later'))
    queue.enqueue(entry('a'))
    await queue.idle()
    expect(calls).toEqual([
      'lock',
      'prepare a',
      'sign',
      'submit',
      'a step later',
    ])
  })

  it('goes out once the reader is confirmed, not before', async () => {
    signed = () => now('asking')
    queue.enqueue(entry('a'))
    await passes(5_000)
    expect(calls).toEqual(['lock', 'prepare a', 'sign'])
    now('yes')
    await queue.idle()
    expect(calls).toEqual(['lock', 'prepare a', 'sign', 'submit'])
    expect(reports).toEqual([['a', { status: 'sent' }]])
  })

  it.each([
    [59_000, ['submit'], { status: 'sent' }],
    [60_000, [], { status: 'failed', code: 'TAB_PREPARE_EXPIRED' }],
  ])(
    'the age counts from the press, three minutes before its tip was made: confirmed after %i ms',
    async (ms, more, end) => {
      const at = Date.now()
      signed = () => now('asking')
      queue.enqueue(entry('a', { createdAt: at, pressedAt: at - 180_000 }))
      await passes(ms)
      now('yes')
      await queue.idle()
      expect(calls).toEqual(['lock', 'prepare a', 'sign', ...more])
      expect(reports).toEqual([['a', end]])
    }
  )

  it('the balance closes then: not sent, and nothing of it stays', async () => {
    signed = () => now('closed')
    queue.enqueue(entry('a'))
    await queue.idle()
    expect(calls).toEqual(['lock', 'prepare a', 'sign'])
    expect(reports).toEqual([['a', { status: 'failed', code: 'NOT_SENT' }]])
    expect(stored()).toEqual([])
  })

  it.each([1_000, 240_000])(
    'somebody else is here after %i ms: it is put aside for its reader, and says nothing',
    async (ms) => {
      signed = () => now('asking')
      queue.enqueue(entry('a'))
      await passes(ms)
      now('gone')
      await queue.idle()
      expect({ calls, reports }).toEqual({
        calls: ['lock', 'prepare a', 'sign'],
        reports: [],
      })
      expect(outbox.list(READER.userId)[0]).toMatchObject({ waiting: true })
    }
  )

  it('another tab has the tip by then: this page ends nothing of it', async () => {
    signed = () => {
      mine = false
      now('closed')
    }
    queue.enqueue(entry('a'))
    await queue.idle()
    expect(calls).toEqual(['lock', 'prepare a', 'sign'])
    expect(reports).not.toContainEqual([
      'a',
      expect.objectContaining({ status: 'failed' }),
    ])
    expect(stored()).toEqual(['a'])
  })
})

describe('once somebody else is here', () => {
  it('nothing of the last reader is signed, and nothing is written for it', async () => {
    signs = () => now('gone')
    queue.enqueue(entry('a'))
    await queue.idle()
    expect({ calls, reports }).toEqual({
      calls: ['lock', 'prepare a'],
      reports: [],
    })
    expect(outbox.list(READER.userId)[0]!.signBase).toBeUndefined()
  })

  it('a prepare of the last reader that was given up on is not closed in their name', async () => {
    held.add('prepare')
    queue.enqueue(entry('a'))
    await passes(NO_ANSWER_MS)
    now('gone')
    answers.prepare[0]!()
    await passes(5_000)
    expect(calls).toEqual(['lock', 'prepare a'])
  })

  it('the end of a tip that has left is told to nobody', async () => {
    held.add('submit')
    queue.enqueue(entry('a'))
    await passes(0)
    expect(calls.at(-1)).toBe('submit')
    now('gone')
    answers.submit[0]!()
    await queue.idle()
    expect(reports).toEqual([])
  })
})

describe('once the balance takes no tips', () => {
  it('a signed tip from before stays, for the server to say how it ended', async () => {
    now('closed')
    const submit = { prepareId: 'p-a', receipt, signature: 'signed' } as never
    queue.enqueue(entry('a', { submit }))
    await queue.idle()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: [],
      reports: [],
      stored: ['a'],
    })
  })

  it('one that may have left is not said to be not sent', async () => {
    signed = () => now('closed')
    const submit = { prepareId: 'p-a', receipt, signature: 'signed' } as never
    queue.enqueue(entry('a', { submit }))
    await queue.idle()
    expect(reports).not.toContainEqual([
      'a',
      expect.objectContaining({ status: 'failed' }),
    ])
    expect(stored()).toEqual(['a'])
  })

  it('it closes as the tip gets its lock: not sent, and nothing of it stays', async () => {
    locked = () => now('closed')
    queue.enqueue(entry('a'))
    await queue.idle()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: ['lock', 'release a'],
      reports: [['a', { status: 'failed', code: 'NOT_SENT' }]],
      stored: [],
    })
  })

  it('another tab has the tip as its lock is given here: this page ends nothing of it', async () => {
    locked = () => {
      mine = false
      now('closed')
    }
    queue.enqueue(entry('a'))
    await queue.idle()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: ['lock'],
      reports: [],
      stored: ['a'],
    })
  })
})

describe('the balance closes and is open again before the turn of a tip with a saved voucher', () => {
  const submit = { prepareId: 'p-a', receipt, signature: 'signed' } as never
  const closesInLine = async () => {
    now('asking')
    await passes(100)
    closings += 1
    now('yes')
    await queue.idle()
  }

  it('its reader sends it now, so it has not left: it ends as not sent, its prepare closed', async () => {
    queue.enqueue(entry('a', { submit }), closings)
    await closesInLine()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: ['release a'],
      reports: [['a', { status: 'failed', code: 'NOT_SENT' }]],
      stored: [],
    })
  })

  it('the closing came before that press: it goes out', async () => {
    closings += 1
    queue.enqueue(entry('a', { submit }), closings)
    await queue.idle()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: ['lock', 'submit'],
      reports: [['a', { status: 'sent' }]],
      // Until the server lists it.
      stored: ['a'],
    })
  })

  it('the press was made before the closing, and the tip is queued after it: it ends', async () => {
    const atPress = closings
    closings += 1
    queue.enqueue(entry('a'), atPress)
    await queue.idle()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: ['release a'],
      reports: [['a', { status: 'failed', code: 'NOT_SENT' }]],
      stored: [],
    })
  })

  it('it may have left: it is sent again, and the server says how it ended', async () => {
    queue.enqueue(entry('a', { submit }))
    await closesInLine()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: ['lock', 'submit'],
      reports: [['a', { status: 'sent' }]],
      // Until the server lists it.
      stored: ['a'],
    })
  })

  it('its submit left on this press, and had no answer: from then on it may have left', async () => {
    held.add('submit')
    const pressed = entry('a', { submit })
    queue.enqueue(pressed, closings)
    await passes(NO_ANSWER_MS)
    await queue.idle()
    expect(calls).toEqual(['lock', 'submit'])
    expect(stored()).toEqual(['a'])
    held.clear()
    closings += 1
    queue.enqueue(pressed)
    await queue.idle()
    expect(calls).toEqual(['lock', 'submit', 'lock', 'submit'])
    expect(reports.at(-1)).toEqual(['a', { status: 'sent' }])
  })
})
