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
import { afterSubmitRefusal } from '../../lib/tab-ui/tip-flow'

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
/** How the server takes each release, in turn: it closes the prepare, once
 * nothing more is said here. */
type Release = 'closed' | 'false' | 'an error' | 'UNAUTHENTICATED' | 'no answer'
let releases: Release[]
/** The prepares whose tips the server has accepted. */
let accepted: Set<string>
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
  // The order of the real flow: prepare, sign, save, submit, and the release
  // of a signed tip that was refused.
  async send(entry, _key, deps) {
    let submit = entry.submit
    try {
      read()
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
      return submit
        ? afterSubmitRefusal(
            { code: data.code, message: null },
            deps.releasePrepare,
            entry.requestId,
            submit.prepareId
          )
        : refused(data.code)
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
/** The page looks at its kept tips again, and asks for each that no press of
 * its reader has to send. */
const resumes = async () => {
  for (const tip of outbox.list(READER.userId))
    if (!tip.waiting) queue.enqueue(tip)
  await passes(NO_ANSWER_MS)
  await queue.idle()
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
  releases = []
  accepted = new Set()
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
      submitTip: (async ({ prepareId }: { prepareId: string }) => {
        calls.push('submit')
        accepted.add(prepareId)
        return answered('submit', { status: 'ACCEPTED' })
      }) as never,
      releasePrepare: async ({ requestId, prepareId }) => {
        calls.push(`release ${prepareId ?? requestId}`)
        const how = releases.shift() ?? 'closed'
        if (how === 'no answer') return new Promise<boolean>(() => {})
        if (how === 'an error') throw new Error('Server Error')
        if (how === 'UNAUTHENTICATED')
          throw Object.assign(new Error(how), { data: { code: how } })
        return how === 'closed'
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
    [
      60_000,
      ['release p-a'],
      { status: 'failed', code: 'TAB_PREPARE_EXPIRED' },
    ],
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
    expect(calls).toEqual(['lock', 'prepare a', 'sign', 'release p-a'])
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

describe('several tips in line as the balance closes, and then somebody else is here', () => {
  it('none of them ends in the name of the last reader, and none is asked for or closed', async () => {
    held.add('prepare')
    queue.enqueue(entry('a'))
    queue.enqueue(entry('b'))
    await passes(0)
    closings += 1
    now('gone')
    answers.prepare[0]!()
    await queue.idle()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: ['lock', 'prepare a'],
      reports: [],
      stored: ['a', 'b'],
    })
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

  it('it closes as this browser reads its key: nothing is prepared any more, and what an earlier step prepared is closed', async () => {
    read = () => void (closings += 1)
    queue.enqueue(entry('a'))
    await queue.idle()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: ['lock', 'release a'],
      reports: [['a', { status: 'failed', code: 'NOT_SENT' }]],
      stored: [],
    })
  })

  it('a tip that goes under a new id is still the same press: it ends, also when the closing came between two of its steps', async () => {
    vi.spyOn(signer, 'send').mockImplementationOnce(
      async ({ requestId }, _key, deps) => {
        deps.renameRequest!(requestId, 'b')
        now('gone')
        return refused('NOT_THIS_READER')
      }
    )
    queue.enqueue(entry('a'))
    await queue.idle()
    expect({ calls, stored: stored() }).toEqual({
      calls: ['lock'],
      stored: ['b'],
    })
    closings += 1
    now('yes')
    await resumes()
    expect({ calls, reports, stored: stored() }).toEqual({
      calls: ['lock', 'release b'],
      reports: [['b', { status: 'failed', code: 'NOT_SENT' }]],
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

describe('a tip is signed as the balance closes, so its voucher never leaves', () => {
  const failures: Release[] = [
    'an error',
    'UNAUTHENTICATED',
    'false',
    'no answer',
  ]
  const ended = {
    reports: ['a', { status: 'failed', code: 'NOT_SENT' }],
    stored: [],
    accepted: 0,
  }
  const end = () => ({
    reports: reports.at(-1),
    stored: stored(),
    accepted: accepted.size,
  })

  it('its prepare is closed: it ends as not sent', async () => {
    signs = () => void (closings += 1)
    queue.enqueue(entry('a'), closings)
    await queue.idle()
    expect(calls).toEqual(['lock', 'prepare a', 'sign', 'release p-a'])
    expect(end()).toEqual(ended)
  })

  it.each(failures)(
    'the release fails (%s), and the balance is open again: it is not sent later, and ends as not sent',
    async (how) => {
      releases = [how]
      signs = () => void (closings += 1)
      queue.enqueue(entry('a'), closings)
      await passes(NO_ANSWER_MS)
      await queue.idle()
      await resumes()
      await resumes()
      expect(calls).toEqual([
        'lock',
        'prepare a',
        'sign',
        'release p-a',
        'release a',
      ])
      expect(end()).toEqual(ended)
    }
  )

  it.each(failures)(
    'the release fails (%s) while the balance is still closed: it is not sent once it is open again',
    async (how) => {
      releases = [how]
      signs = () => {
        closings += 1
        now('closed')
      }
      queue.enqueue(entry('a'), closings)
      await passes(NO_ANSWER_MS)
      await queue.idle()
      now('yes')
      await resumes()
      await resumes()
      expect(calls).not.toContain('submit')
      expect(end()).toEqual(ended)
    }
  )

  it('the next press of the same tip is one tip', async () => {
    releases = ['an error']
    signs = () => void (closings += 1)
    queue.enqueue(entry('a'), closings)
    await queue.idle()
    await resumes()
    signs = () => {}
    queue.enqueue(entry('b'), closings)
    await queue.idle()
    expect(reports.at(-1)).toEqual(['b', { status: 'sent' }])
    expect([...accepted]).toEqual(['p-b'])
  })
})

describe('a voucher has left, its answer is lost, and the balance closes and is open again', () => {
  const closesAndOpens = async () => {
    closings += 1
    now('closed')
    await passes(1_000)
    now('yes')
  }
  const oneTip = () => {
    expect(reports.at(-1)).toEqual(['a', { status: 'sent' }])
    expect(reports.map(([, { status }]) => status)).not.toContain('failed')
    expect([...accepted]).toEqual(['p-a'])
    expect(calls.filter((call) => call.startsWith('release'))).toEqual([])
  }

  it.each(['after', 'before'])(
    'it is asked for again, and is one accepted tip, never "not sent": it closes %s the wait for the answer is over',
    async (when) => {
      held.add('submit')
      queue.enqueue(entry('a'), closings)
      await passes(100)
      expect(calls).toEqual(['lock', 'prepare a', 'sign', 'submit'])
      if (when === 'before') await closesAndOpens()
      await passes(NO_ANSWER_MS)
      await queue.idle()
      if (when === 'after') await closesAndOpens()
      held.clear()
      await resumes()
      expect(calls).toEqual([
        'lock',
        'prepare a',
        'sign',
        'submit',
        'lock',
        'submit',
      ])
      oneTip()
    }
  )

  // Only a stand-in signer can do this: the real flow signs one voucher for a
  // press, and never another one once a submit was made.
  it('a second voucher that was saved for the press does not make it one that never left', async () => {
    vi.spyOn(signer, 'send').mockImplementationOnce(
      async ({ requestId }, _key, deps) => {
        const { prepareId } = (await deps.prepareTip({
          requestId,
        } as never)) as { prepareId: string }
        const voucher = { prepareId, receipt, signature: 'first' } as never
        deps.saveSubmit(requestId, voucher)
        await deps.submitTip(voucher)
        // Its answer is lost here.
        const second = { prepareId, receipt, signature: 'second' } as never
        deps.saveSubmit(requestId, second)
        return { kind: 'unconfirmed' }
      }
    )
    queue.enqueue(entry('a'), closings)
    await queue.idle()
    expect(reports).toEqual([['a', { status: 'checking' }]])
    await closesAndOpens()
    await resumes()
    oneTip()
  })
})
