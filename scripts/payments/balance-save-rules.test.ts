// @vitest-environment happy-dom
/**
 * The save rules around a balance tip's signed voucher: a resend is never saved again, so a failed re-save never turns a
 * voucher that left into "not charged"; a refusal made on the device ends
 * the flow instead of renaming a voucher that may be accepted; a saved
 * voucher keeps its request id; the outbox survives a value it cannot read, and a
 * shared device keeps no old entries; the share code rides inside the
 * signed submit.
 */
import { describe, expect, it } from 'vitest'
import {
  OUTBOX_MAX_AGE_MS,
  createOutbox,
  type OutboxEntry,
  type SignedSubmit,
} from '../../lib/payments/outbox'
import { createSendQueue } from '../../lib/payments/send-queue'
import { writeTipIds } from '../../lib/payments/tipEnds'
import { sendBalanceTip, type BalanceTipDeps } from '../../lib/payments/tip'
import type { JobStatus } from '../../lib/payments/tip-machine'
import type {
  PreparedTabTip,
  SignTabTipResult,
  SubmittedTabTip,
} from '../../lib/stellar/v2/tab'

function memoryStore(initial?: string) {
  const data = new Map<string, string>()
  if (initial !== undefined) data.set('quilltip-balance-tips', initial)
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  }
}

/** When every tip here was made, unless a case says otherwise. One time for
 * the file: the queue knows a press by its id and its time, so a tip that is
 * stored and one that is queued must carry the same. */
const MADE_AT = Date.now()

const entry = (o: Partial<OutboxEntry> = {}): OutboxEntry => ({
  requestId: 'req-1',
  userId: 'u',
  articleId: 'article-1',
  passage: null,
  amountCents: 100,
  estimate: '1',
  createdAt: MADE_AT,
  meta: { articleTitle: 'T', writerName: 'W', href: null },
  ...o,
})

const prepared = (requestId: string) =>
  ({
    prepareId: `p-${requestId}`,
    receipt: { clientRef: `ref-${requestId}` },
  }) as unknown as PreparedTabTip
const signedOf = (p: PreparedTabTip) =>
  ({
    kind: 'signed',
    submit: { prepareId: p.prepareId, receipt: p.receipt, signature: 's' },
  }) as unknown as SignTabTipResult
const acceptedOf = () =>
  ({
    receiptId: 'r',
    receipt: { amount: '1' },
    voucher: { writer: 'GW' },
    alreadyAccepted: false,
  }) as unknown as SubmittedTabTip

/** Deps over a scripted server; every call is recorded. */
function deps(o: {
  submit: (n: number) => Promise<SubmittedTabTip>
  save?: (n: number) => boolean
  rename?: () => void
  sign?: (p: PreparedTabTip, n: number) => SignTabTipResult
}) {
  const calls = {
    prepares: [] as string[],
    submits: [] as SignedSubmit[],
    saves: 0,
    renames: [] as string[],
  }
  let signs = 0
  const d: BalanceTipDeps = {
    prepareTip: async (a) => {
      calls.prepares.push(a.requestId)
      return prepared(a.requestId)
    },
    submitTip: async (a) => {
      calls.submits.push(a as SignedSubmit)
      return o.submit(calls.submits.length)
    },
    sign: async (p) => o.sign?.(p, ++signs) ?? signedOf(p),
    commit: async () => {},
    newRequestId: () => `fresh-${calls.prepares.length}`,
    saveSubmit: () => (o.save ? o.save(++calls.saves) : (++calls.saves, true)),
    renameRequest: (from, to) => {
      calls.renames.push(`${from}->${to}`)
      o.rename?.()
    },
    sleep: async () => {},
  }
  return { d, calls }
}

const lost = () => Promise.reject(new Error('network'))

describe('a resend is never saved again', () => {
  it.each([false, true])(
    'closes only the refused prepare before offering a new press (its voucher saved before: %s)',
    async (saved) => {
      const { d, calls } = deps({
        submit: () => Promise.reject({ data: { code: 'TAB_OVER_BALANCE' } }),
      })
      const released: unknown[] = []
      d.releasePrepare = async (args) => {
        released.push(args)
        return true
      }
      const submit = { prepareId: 'p-req-1', signature: 's' } as SignedSubmit
      const out = await sendBalanceTip(entry(saved ? { submit } : {}), 0, d)
      expect(out).toMatchObject({ kind: 'refused', code: 'TAB_OVER_BALANCE' })
      expect(released).toEqual([{ requestId: 'req-1', prepareId: 'p-req-1' }])
      expect(calls.submits).toHaveLength(1)
      expect(calls.prepares).toHaveLength(saved ? 0 : 1)
    }
  )

  it.each([
    'TAB_TIP_PENDING',
    'TAB_DUPLICATE_REFERENCE',
    'UNAUTHENTICATED',
    'TAB_NOT_ACCEPTED',
  ])('does not release a prepare for %s', async (code) => {
    const { d } = deps({ submit: () => Promise.reject({ data: { code } }) })
    let releases = 0
    d.releasePrepare = async () => {
      releases++
      return true
    }
    await sendBalanceTip(entry(), 0, d)
    expect(releases).toBe(0)
  })

  it('keeps checking when another submit may have beaten the release', async () => {
    const { d } = deps({
      submit: () => Promise.reject({ data: { code: 'TAB_DAILY_LIMIT' } }),
    })
    d.releasePrepare = async () => false
    expect(await sendBalanceTip(entry(), 0, d)).toEqual({ kind: 'unconfirmed' })
  })

  it('saves the voucher once and resends it, even when a second save would fail', async () => {
    const { d, calls } = deps({
      submit: (n) => (n < 3 ? lost() : Promise.resolve(acceptedOf())),
      save: (n) => n === 1,
    })
    const out = await sendBalanceTip(entry(), 0, d)
    expect(out.kind).toBe('accepted')
    expect(calls.saves).toBe(1)
    expect(calls.submits).toHaveLength(3)
    expect(new Set(calls.submits)).toHaveLength(1)
  })

  it('in the queue: a lost reply then a failed re-save stays not known, never "not charged"', async () => {
    const store = memoryStore()
    const outbox = createOutbox(store)
    const reports: Array<[string, JobStatus]> = []
    outbox.put(entry(), true)
    let saves = 0
    const queue = createSendQueue(
      { userId: 'u', readerAddress: 'G' },
      {
        context: () => ({
          binding: { userId: 'u', readerAddress: 'G' },
          signer: {
            scope: { readerAddress: 'G' },
            send: (e, keyId, q) =>
              sendBalanceTip(e, keyId, {
                ...q,
                sign: async (p) => signedOf(p),
                commit: async () => {},
                // The first save holds; a later one would not.
                saveSubmit: (id, s) =>
                  ++saves === 1 ? q.saveSubmit(id, s) : false,
                sleep: async () => {},
              }),
          },
          keyId: 0,
        }),
        outbox,
        convex: {
          prepareTip: async (a) => prepared(a.requestId) as never,
          submitTip: async () => {
            throw new Error('network')
          },
        },
        newRequestId: () => 'fresh',
        report: (id, job) => reports.push([id, job]),
        lock: async (_n, fn) => ({ ran: true, value: await fn() }),
      }
    )
    queue.enqueue(entry())
    await queue.idle()
    expect(reports.at(-1)).toEqual(['req-1', { status: 'checking' }])
    expect(outbox.list('u')[0]?.submit).toBeDefined()
  })

  it('a refusal made on the device after a submit left (NOT_SENT) is not known', async () => {
    const store = memoryStore()
    const outbox = createOutbox(store)
    const reports: Array<[string, JobStatus]> = []
    const signedEntry = entry({
      submit: { prepareId: 'p', receipt: {} as never, signature: 's' },
    })
    outbox.put(signedEntry, true)
    const queue = createSendQueue(
      { userId: 'u', readerAddress: 'G' },
      {
        context: () => ({
          binding: { userId: 'u', readerAddress: 'G' },
          signer: {
            scope: { readerAddress: 'G' },
            send: async () => ({
              kind: 'refused',
              code: 'NOT_SENT',
              message: null,
            }),
          },
          keyId: 0,
        }),
        outbox,
        convex: {
          prepareTip: async () => undefined as never,
          submitTip: async () => undefined as never,
        },
        newRequestId: () => 'fresh',
        report: (id, job) => reports.push([id, job]),
        lock: async (_n, fn) => ({ ran: true, value: await fn() }),
      }
    )
    queue.enqueue(signedEntry)
    await queue.idle()
    expect(reports.at(-1)).toEqual(['req-1', { status: 'checking' }])
    expect(outbox.list('u')).toHaveLength(1)
  })
})

describe('a refusal made on the device ends the flow', () => {
  for (const code of ['NOT_THIS_READER', 'NOT_SENT'])
    it(`${code} on a submit never renames the voucher or prepares again`, async () => {
      const { d, calls } = deps({
        submit: () =>
          Promise.reject(
            Object.assign(new Error(code), { data: { code, message: null } })
          ),
      })
      const out = await sendBalanceTip(entry(), 0, d)
      expect(out).toMatchObject({ kind: 'refused', code })
      expect(calls.renames).toEqual([])
      expect(calls.prepares).toEqual(['req-1'])
    })

  /** A signer that asks for another prepare at once, over a stored tip. */
  async function askedAgain(stored: OutboxEntry) {
    const outbox = createOutbox(memoryStore())
    outbox.put(stored, true)
    const reports: Array<[string, JobStatus]> = []
    const calls = { prepares: 0, submits: 0, renamed: false }
    const queue = createSendQueue(
      { userId: 'u', readerAddress: 'G' },
      {
        context: () => ({
          binding: { userId: 'u', readerAddress: 'G' },
          signer: {
            scope: { readerAddress: 'G' },
            send: async (_e, _k, q) => {
              q.renameRequest('req-1', 'fresh')
              calls.renamed = true
              return new Promise(() => {})
            },
          },
          keyId: 0,
        }),
        outbox,
        convex: {
          prepareTip: async () => (calls.prepares++, undefined as never),
          submitTip: async () => (calls.submits++, undefined as never),
        },
        newRequestId: () => 'fresh',
        report: (id, job) => reports.push([id, job]),
        lock: async (_n, fn) => ({ ran: true, value: await fn() }),
      }
    )
    queue.enqueue(outbox.list('u')[0]!)
    await new Promise((r) => setTimeout(r, 0))
    return { entries: outbox.list('u'), reports, calls }
  }

  it('a saved voucher keeps its request id: it is only checked from there', async () => {
    const submit = { signature: 's' } as never
    const { entries, reports, calls } = await askedAgain(entry({ submit }))
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      requestId: 'req-1',
      submit: { signature: 's' },
      taken: true,
    })
    expect(entries[0]!.originId).toBeUndefined()
    expect(reports.at(-1)).toEqual(['req-1', { status: 'checking' }])
    expect(calls).toEqual({ prepares: 0, submits: 0, renamed: false })
  })

  it('a tip without a voucher takes the new request id', async () => {
    const { entries, calls } = await askedAgain(entry())
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ requestId: 'fresh', originId: 'req-1' })
    expect(entries[0]!.submit).toBeUndefined()
    expect(entries[0]!.taken).toBeUndefined()
    expect(calls.renamed).toBe(true)
  })
})

describe('rules of the flow around a failed save or rename', () => {
  it('after a failed save the flow asks for no new request id', async () => {
    const { d, calls } = deps({
      submit: () => Promise.resolve(acceptedOf()),
      save: () => false,
      sign: (p, n) =>
        n === 1 ? signedOf(p) : ({ kind: 'retry_prepare' } as SignTabTipResult),
    })
    const released: string[] = []
    d.releasePrepare = async ({ requestId }) => {
      released.push(requestId)
      return true
    }
    const out = await sendBalanceTip(entry(), 0, d)
    expect(released).toEqual(['req-1'])
    expect(out).toMatchObject({ kind: 'refused', code: 'NOT_SENT' })
    expect(calls.submits).toHaveLength(0)
    expect(calls.renames).toEqual([])
  })

  it('a tip renamed and not prepared yet supplies the same predecessor', async () => {
    const { d, calls } = deps({ submit: async () => acceptedOf() })
    const seen: unknown[] = []
    d.prepareTip = async (args) => {
      seen.push(args)
      return prepared(args.requestId)
    }
    await sendBalanceTip(
      entry({
        requestId: 'fresh-1',
        originId: 'req-1',
        replacesRequestId: 'req-1',
      }),
      0,
      d
    )
    expect(seen).toMatchObject([
      { requestId: 'fresh-1', replacesRequestId: 'req-1' },
    ])
    expect(calls.saves).toBe(1)
    expect(calls.submits).toHaveLength(1)
  })

  it('a rename that cannot be saved stops the flow before a second prepare', async () => {
    const { d, calls } = deps({
      submit: () => Promise.resolve(acceptedOf()),
      sign: (p, n) =>
        n === 1 ? ({ kind: 'retry_prepare' } as SignTabTipResult) : signedOf(p),
      rename: () => {
        throw new Error('Could not save the new tip request ID')
      },
    })
    await expect(sendBalanceTip(entry(), 0, d)).rejects.toThrow(
      'Could not save'
    )
    expect(calls.prepares).toEqual(['req-1'])
    expect(calls.submits).toHaveLength(0)
  })
})

describe('the stored outbox', () => {
  it('a stored value it cannot read is no entries, and tips can be saved again', () => {
    for (const bad of ['{not json', '{"a":1}', '42']) {
      const store = memoryStore(bad)
      const outbox = createOutbox(store)
      expect(outbox.list('u')).toEqual([])
      expect(outbox.put(entry(), true)).toBe(true)
      expect(outbox.list('u')).toHaveLength(1)
    }
  })

  it('keeps nothing durable when storage itself refuses to read', () => {
    const outbox = createOutbox({
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {},
    })
    expect(outbox.put(entry(), true)).toBe(false)
  })

  it('drops entries older than a day, for every user', () => {
    const store = memoryStore()
    const outbox = createOutbox(store)
    const old = Date.now() - OUTBOX_MAX_AGE_MS - 1
    outbox.put(entry({ requestId: 'old-a', createdAt: old }))
    outbox.put(entry({ requestId: 'old-b', userId: 'v', createdAt: old }))
    outbox.put(entry({ requestId: 'new-a' }))
    expect(outbox.list('u').map((e) => e.requestId)).toEqual(['new-a'])
    expect(outbox.list('v')).toEqual([])
    expect(store.data.get('quilltip-balance-tips')).not.toContain('old-b')
  })

  it('sign-out drops unsent tips and keeps signed ones for their outcome, without words', () => {
    const store = memoryStore()
    const outbox = createOutbox(store)
    outbox.put(entry({ requestId: 'unsent' }))
    outbox.put(
      entry({
        requestId: 'signed',
        passage: { text: 'A private line', startOffset: 3, endOffset: 17 },
        meta: {
          articleTitle: 'Twenty grams',
          writerName: 'Mara',
          href: '/m/t',
        },
        shareCode: 'code-1',
        submit: { signature: 's', shareCode: 'code-1' } as never,
      })
    )
    outbox.leaveAtSignOut()
    const [kept] = outbox.list('u')
    expect(outbox.list('u').map((e) => e.requestId)).toEqual(['signed'])
    expect(kept).toMatchObject({
      submit: { signature: 's' },
      passage: { text: '', startOffset: 3, endOffset: 17 },
      meta: { articleTitle: '', writerName: '', href: null },
    })
    const raw = store.data.get('quilltip-balance-tips')!
    for (const word of ['A private line', 'Twenty grams', 'Mara', 'code-1'])
      expect(raw).not.toContain(word)
  })

  it('the sign-out cleanup runs it', async () => {
    const { cleanups } = await import('../../shell/signOut/pocket')
    const run = cleanups.find((c) => c.name === 'unsent tips')!
    const before = window.localStorage.getItem('quilltip-balance-tips')
    createOutbox().put(entry({ requestId: 'unsent-2' }), true)
    writeTipIds('u', ['unsent-2', 'renamed-2'])
    await run.run({ unfinished: [] } as never)
    expect(createOutbox().list('u')).toEqual([])
    // The records of tips' ids go too.
    expect(
      Object.keys(window.localStorage).filter((k) =>
        k.startsWith('quilltip-tip-')
      )
    ).toEqual([])
    if (before === null) window.localStorage.removeItem('quilltip-balance-tips')
  })
})

describe('the share code', () => {
  it('rides inside the saved, signed submit, and a resume sends the same', async () => {
    const saved: SignedSubmit[] = []
    const { d, calls } = deps({ submit: () => Promise.resolve(acceptedOf()) })
    d.saveSubmit = (_id, s) => (saved.push(s), true)
    await sendBalanceTip(entry({ shareCode: 'abc123' }), 0, d)
    expect(saved[0]).toMatchObject({ shareCode: 'abc123' })
    expect(calls.submits[0]).toMatchObject({ shareCode: 'abc123' })
    // Sent again, it is exactly what was saved.
    const again = deps({ submit: () => Promise.resolve(acceptedOf()) })
    await sendBalanceTip(entry({ submit: saved[0] }), 0, again.d)
    expect(again.calls.submits[0]).toEqual(saved[0])
  })

  it('is absent when the reader came by no share link', async () => {
    const { d, calls } = deps({ submit: () => Promise.resolve(acceptedOf()) })
    await sendBalanceTip(entry(), 0, d)
    expect(calls.submits[0]).not.toHaveProperty('shareCode')
  })
})

describe('the queue tells the other tabs every id a tip has had', () => {
  it('before the first prepare, and on a rename before the new id is used', async () => {
    const outbox = createOutbox(memoryStore())
    const events: string[] = []
    outbox.put(entry(), true)
    const queue = createSendQueue(
      { userId: 'u', readerAddress: 'G' },
      {
        context: () => ({
          binding: { userId: 'u', readerAddress: 'G' },
          signer: {
            scope: { readerAddress: 'G' },
            send: (e, keyId, q) => {
              let signs = 0
              return sendBalanceTip(e, keyId, {
                ...q,
                // The first signature meets a changed ledger: a fresh
                // prepare under a new id.
                sign: async (p) =>
                  ++signs === 1
                    ? ({ kind: 'retry_prepare' } as SignTabTipResult)
                    : signedOf(p),
                commit: async () => {},
                sleep: async () => {},
              })
            },
          },
          keyId: 0,
        }),
        outbox,
        convex: {
          prepareTip: async (a) => {
            events.push(`prepare ${a.requestId}`)
            return prepared(a.requestId) as never
          },
          submitTip: async () => {
            events.push('submit')
            return acceptedOf() as never
          },
        },
        newRequestId: () => 'fresh-1',
        report: () => {},
        lock: async (_n, fn) => ({ ran: true, value: await fn() }),
        noteIds: (ids) => {
          events.push(`ids ${ids.join(',')}`)
          return true
        },
      }
    )
    queue.enqueue(entry())
    await queue.idle()
    expect(events).toEqual([
      'ids req-1',
      'prepare req-1',
      'ids req-1,fresh-1',
      'prepare fresh-1',
      'submit',
    ])
    // The entry keeps every id it has had.
    expect(outbox.list('u')[0]).toMatchObject({
      requestId: 'fresh-1',
      originId: 'req-1',
      replacesRequestId: 'req-1',
    })
  })
})

describe('a rename whose record of ids cannot be written', () => {
  it('never uses the new id: no prepare under it, and the entry keeps its id', async () => {
    const outbox = createOutbox(memoryStore())
    const events: string[] = []
    const reports: Array<[string, JobStatus]> = []
    outbox.put(entry(), true)
    let writes = 0
    const queue = createSendQueue(
      { userId: 'u', readerAddress: 'G' },
      {
        context: () => ({
          binding: { userId: 'u', readerAddress: 'G' },
          signer: {
            scope: { readerAddress: 'G' },
            send: (e, keyId, q) =>
              sendBalanceTip(e, keyId, {
                ...q,
                sign: async () =>
                  ({ kind: 'retry_prepare' }) as SignTabTipResult,
                commit: async () => {},
                sleep: async () => {},
              }),
          },
          keyId: 0,
        }),
        outbox,
        convex: {
          prepareTip: async (a) => {
            events.push(`prepare ${a.requestId}`)
            return prepared(a.requestId) as never
          },
          submitTip: async () => acceptedOf() as never,
        },
        newRequestId: () => 'fresh-1',
        report: (id, job) => void reports.push([id, job]),
        lock: async (_n, fn) => ({ ran: true, value: await fn() }),
        // The first write holds; the rename's write is refused (storage full).
        noteIds: () => ++writes === 1,
      }
    )
    queue.enqueue(entry())
    await queue.idle()
    expect(events).toEqual(['prepare req-1'])
    // No voucher was ever signed, so nothing could be accepted: the tip
    // ends here as not sent, and no other id exists for any tab to miss.
    expect(outbox.list('u')).toEqual([])
    expect(reports.at(-1)).toEqual([
      'req-1',
      { status: 'failed', code: 'NOT_SENT' },
    ])
  })
})
