import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'

const sign = vi.hoisted(() => ({
  answer: null as unknown,
  calls: [] as { prepared: unknown; deps: Record<string, unknown> }[],
}))
const bounds = vi.hoisted(() => ({
  answer: null as unknown,
  token: 'CTOKEN' as string | undefined,
  calls: [] as unknown[][],
}))
vi.mock('@/lib/stellar/v2/tab/sign-tip', () => ({
  signTabTip: vi.fn(
    async (prepared: unknown, deps: Record<string, unknown>) => {
      sign.calls.push({ prepared, deps })
      if (sign.answer === 'throw') throw new Error('bad prepare')
      return sign.answer
    }
  ),
}))
const ids = vi.hoisted(() => ({ calls: [] as unknown[][], fail: false }))
vi.mock('@/lib/stellar/v2/ids', () => ({
  articleRef: (id: string) => `ref:${id}`,
  articleId: (...args: unknown[]) => {
    ids.calls.push(args)
    if (ids.fail) throw new Error('bad writer')
    return new Uint8Array([0xab, 0x01])
  },
}))
vi.mock('@/lib/stellar/v2/tab/merkle', () => ({
  receiptLeafHex: () => 'leaf-1',
}))
vi.mock('@/lib/payments/signBounds', () => ({
  buildTokenContractId: () => bounds.token,
  readPriceMemory: () => null,
  signingBounds: (...args: unknown[]) => {
    bounds.calls.push(args)
    return bounds.answer
  },
}))

import {
  HELD_FAST_READS_FOR_MS,
  HELD_READ_MS,
  HELD_SLOW_READ_MS,
  heldEnd,
  holdFirstTip,
  releaseHeld,
  type HeldFirstTip,
  type HeldTipDeps,
} from '@/components/newcomer/live/heldTip'

const SCOPE = { tabContractId: 'CTAB', readerAddress: 'GREADER' }
const TIP = {
  requestId: 'req-1',
  articleId: 'a1',
  amountCents: 100,
  highlight: null,
  madeAt: { steady: 0, wall: 0 },
}
const HOLD = {
  holdId: 'h1',
  status: 'unsigned',
  writer: 'GWRITER',
  receipt: { seq: 1 },
  expiresAt: 600_000,
  lifeMs: 600_000,
}
const refused = (code: string) =>
  Object.assign(new Error(code), { data: { code } })

type Answer = unknown | ((args: Record<string, unknown>) => unknown)

/** The server as the page calls it: one answer (or list of answers) per
 * function, every call kept. */
function rig(answers: Record<string, Answer | Answer[]> = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  const queues = new Map(
    Object.entries(answers).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v])
  )
  let clock = 0
  const forgotten: unknown[][] = []
  const deps: HeldTipDeps = {
    reader: 'reader-1',
    call: async (_kind, fn, args) => {
      const name = getFunctionName(fn as never)
      calls.push({ fn: name, args })
      const queue = queues.get(name)
      const next = Array.isArray(queue)
        ? queue.length > 1
          ? queue.shift()
          : queue[0]
        : queue
      const value = typeof next === 'function' ? next(args) : next
      if (value instanceof Error) throw value
      return value
    },
    scope: Promise.resolve(SCOPE),
    networkPassphrase: 'Test SDF Network ; September 2015',
    keys: {
      getByPublicKey: vi.fn(async () => ({ id: 'device-key' })),
    } as never,
    ledger: {
      forgetPending: vi.fn(async (...args: unknown[]) => {
        forgotten.push(args)
      }),
    } as never,
    now: () => clock,
    sleep: vi.fn(async (ms: number) => {
      clock += ms
    }),
  }
  return {
    deps,
    calls,
    forgotten,
    names: () => calls.map((c) => c.fn),
    at: (ms: number) => (clock = ms),
  }
}

const input = (over: Partial<Parameters<typeof holdFirstTip>[1]> = {}) => ({
  tip: TIP,
  devicePublicKey: 'ab'.repeat(32),
  extractable: false,
  priceUsd: 0.12,
  payTo: 'GWRITER',
  mine: () => true,
  ...over,
})

beforeEach(() => {
  sign.answer = { kind: 'signed', submit: { signature: 'sig-1' } }
  sign.calls.length = 0
  bounds.answer = {
    maxAmount: BigInt(10),
    minAmount: BigInt(8),
    writer: 'GWRITER',
  }
  bounds.token = 'CTOKEN'
  bounds.calls.length = 0
  ids.calls.length = 0
  ids.fail = false
})
afterEach(() => vi.clearAllMocks())

describe('holdFirstTip', () => {
  it('holds, signs within the page’s bounds, and hands the signature over', async () => {
    const r = rig({
      'firstTips:hold': HOLD,
      'firstTips:sign': { status: 'held' },
    })
    const held = await holdFirstTip(r.deps, input())
    expect(held).toEqual({
      holdId: 'h1',
      requestId: 'req-1',
      endsAt: 600_000,
      writer: 'GWRITER',
      leafHash: 'leaf-1',
    })
    expect(r.names()).toEqual(['firstTips:hold', 'firstTips:sign'])
    expect(r.calls[0]!.args).toEqual({
      devicePublicKey: 'ab'.repeat(32),
      extractable: false,
      forAccount: 'reader-1',
      requestId: 'req-1',
      articleId: 'a1',
      amountCents: 100,
      highlight: null,
    })
    expect(r.calls[1]!.args).toEqual({ holdId: 'h1', signature: 'sig-1' })
    // The receipt's article, as derived for the page's writer.
    expect(ids.calls).toEqual([['GWRITER', 'ref:a1']])
    // Bound as any tip: the press's price, this build's token, the page's
    // writer.
    expect(bounds.calls[0]!.slice(0, 2)).toEqual([
      {
        amountCents: 100,
        priceUsd: 0.12,
        priceToken: 'CTOKEN',
        payTo: 'GWRITER',
      },
      { tokenContractId: 'CTOKEN' },
    ])
    const deps = sign.calls[0]!.deps
    expect({
      prepareId: (sign.calls[0]!.prepared as { prepareId: string }).prepareId,
      maxAmount: deps.maxAmount,
      minAmount: deps.minAmount,
      writer: deps.writer,
      keyId: deps.keyId,
      article: deps.articleId,
      tab: deps.tabContractId,
      reader: deps.readerAddress,
    }).toEqual({
      prepareId: 'h1',
      maxAmount: BigInt(10),
      minAmount: BigInt(8),
      writer: 'GWRITER',
      keyId: 0,
      article: 'ab01',
      tab: 'CTAB',
      reader: 'GREADER',
    })
  })

  it('names the press, and nothing else of it', async () => {
    const press = { id: 'press-2', names: ['press-1'], first: 'press-1' }
    const asked = async (more: object) => {
      const r = rig({
        'firstTips:hold': HOLD,
        'firstTips:sign': { status: 'held' },
      })
      const { tip } = input()
      await holdFirstTip(r.deps, input({ tip: { ...tip, ...more } }))
      return r.calls[0]!.args
    }
    expect(await asked({ press, replaces: 'req-0' })).toEqual({
      ...(await asked({})),
      pressId: 'press-2',
    })
  })

  it('asks for nothing with no price, payee or token, or once the run ended', async () => {
    for (const over of [
      { priceUsd: null },
      { priceUsd: 0 },
      { payTo: null },
      { mine: () => false },
    ]) {
      const r = rig({ 'firstTips:hold': HOLD })
      expect(await holdFirstTip(r.deps, input(over))).toBeNull()
      expect(r.calls).toEqual([])
    }
    bounds.token = undefined
    const r = rig({ 'firstTips:hold': HOLD })
    expect(await holdFirstTip(r.deps, input())).toBeNull()
    expect(r.calls).toEqual([])
  })

  it('a refused hold, or a server without holds, is no hold, and nothing is let go', async () => {
    for (const answer of [
      refused('HOLD_LIVE'),
      refused('HOLD_OFF'),
      Object.assign(new Error('Could not find public function'), {
        data: { code: 'NOT_FOUND' },
      }),
    ]) {
      const r = rig({ 'firstTips:hold': answer })
      expect(await holdFirstTip(r.deps, input())).toBeNull()
      expect(r.names()).toEqual(['firstTips:hold'])
    }
  })

  it('a hold with no answer is looked up and let go when the server made it', async () => {
    const r = rig({
      'firstTips:hold': new Error('timeout'),
      'firstTips:state': { holdId: 'h9', status: 'unsigned' },
      'firstTips:release': { status: 'failed' },
    })
    expect(await holdFirstTip(r.deps, input())).toBeNull()
    expect(r.names()).toEqual([
      'firstTips:hold',
      'firstTips:state',
      'firstTips:release',
    ])
    expect(r.calls[1]!.args).toEqual({ requestId: 'req-1' })
    expect(r.calls[2]!.args).toEqual({ holdId: 'h9' })
  })

  it('a hold with no answer that the server never made, or that is no longer unsigned, is left', async () => {
    for (const state of [null, { holdId: 'h9', status: 'failed' }]) {
      const r = rig({
        'firstTips:hold': new Error('timeout'),
        'firstTips:state': state,
      })
      expect(await holdFirstTip(r.deps, input())).toBeNull()
      expect(r.names()).toEqual(['firstTips:hold', 'firstTips:state'])
    }
  })

  it('the same press asked again: held or accepted already, nothing signed again', async () => {
    for (const status of ['held', 'accepted']) {
      const r = rig({ 'firstTips:hold': { ...HOLD, status } })
      expect((await holdFirstTip(r.deps, input()))?.holdId).toBe('h1')
      expect(r.names()).toEqual(['firstTips:hold'])
      expect(sign.calls).toEqual([])
    }
    const r = rig({ 'firstTips:hold': { ...HOLD, status: 'failed' } })
    expect(await holdFirstTip(r.deps, input())).toBeNull()
  })

  it('a signature this browser will not make lets the hold go', async () => {
    const cases: [string, () => void][] = [
      ['bounds', () => (bounds.answer = { refused: 'price-moved' })],
      ['refused', () => (sign.answer = { kind: 'stopped', reason: 'x' })],
      ['no article', () => (ids.fail = true)],
    ]
    for (const [, set] of cases) {
      set()
      const r = rig({
        'firstTips:hold': HOLD,
        'firstTips:release': { status: 'failed' },
      })
      expect(await holdFirstTip(r.deps, input())).toBeNull()
      expect(r.names()).toEqual(['firstTips:hold', 'firstTips:release'])
      sign.answer = { kind: 'signed', submit: { signature: 'sig-1' } }
      ids.fail = false
      bounds.answer = {
        maxAmount: BigInt(10),
        minAmount: BigInt(8),
        writer: 'GWRITER',
      }
    }
  })

  it('a lost ledger write after signing follows the same hold even when release has no answer', async () => {
    sign.answer = { kind: 'retry_prepare', reason: 'concurrent_update' }
    const r = rig({
      'firstTips:hold': HOLD,
      'firstTips:release': new Error('offline'),
    })
    expect((await holdFirstTip(r.deps, input()))?.holdId).toBe('h1')
    expect(sign.calls).toHaveLength(1)
    expect(r.names()).toEqual(['firstTips:hold', 'firstTips:release'])
  })

  it('a write error after signing cannot fall back to a new signature', async () => {
    sign.answer = 'throw'
    const r = rig({
      'firstTips:hold': HOLD,
      'firstTips:release': { status: 'failed' },
    })
    expect((await holdFirstTip(r.deps, input()))?.holdId).toBe('h1')
    expect(r.names()).toEqual(['firstTips:hold', 'firstTips:release'])
  })

  it('no device key here, or the run ended while signing, lets the hold go', async () => {
    const r = rig({
      'firstTips:hold': HOLD,
      'firstTips:release': { status: 'failed' },
    })
    ;(r.deps.keys.getByPublicKey as ReturnType<typeof vi.fn>).mockResolvedValue(
      null
    )
    expect(await holdFirstTip(r.deps, input())).toBeNull()
    expect(r.names()).toEqual(['firstTips:hold', 'firstTips:release'])

    const s = rig({
      'firstTips:hold': HOLD,
      'firstTips:release': { status: 'failed' },
    })
    // The run goes on until the signature is made.
    const signing = holdFirstTip(
      s.deps,
      input({ mine: () => !sign.calls.length })
    )
    expect(await signing).toBeNull()
    expect(s.names()).toEqual(['firstTips:hold', 'firstTips:release'])
  })

  it('a refused signature lets the hold go; one with no answer is kept for the wait', async () => {
    const r = rig({
      'firstTips:hold': HOLD,
      'firstTips:sign': refused('HOLD_INVALID'),
      'firstTips:release': { status: 'failed' },
    })
    expect((await holdFirstTip(r.deps, input()))?.holdId).toBe('h1')
    expect(r.names()).toEqual([
      'firstTips:hold',
      'firstTips:sign',
      'firstTips:release',
    ])
    // Let go: its leaf, written ahead, is never promoted.
    expect(r.forgotten).toEqual([
      [SCOPE, 0, 'GWRITER', 'h1', { seq: 1, leafHash: 'leaf-1' }],
    ])
    const s = rig({
      'firstTips:hold': HOLD,
      'firstTips:sign': new Error('timeout'),
    })
    expect((await holdFirstTip(s.deps, input()))?.holdId).toBe('h1')
    expect(s.forgotten).toEqual([])
  })
})

describe('the hold is told to the page before its signature leaves', () => {
  it('with the hold’s answer: before the sign is sent, and so while its answer is on the way or lost', async () => {
    for (const signAnswer of [
      { status: 'held' },
      new Error('timeout'),
      refused('HOLD_INVALID'),
    ]) {
      const order: string[] = []
      const r = rig({
        'firstTips:hold': { ...HOLD, lifeMs: 400_000 },
        'firstTips:sign': () => {
          order.push('sign sent')
          return signAnswer
        },
        'firstTips:release': { status: 'failed' },
      })
      r.at(1_000)
      const told: unknown[] = []
      await holdFirstTip(
        r.deps,
        input({
          onHold: (held) => {
            order.push('told')
            told.push(held)
          },
        })
      )
      expect(order).toEqual(['told', 'sign sent'])
      expect(told).toEqual([{ requestId: 'req-1', endsAt: 401_000 }])
    }
  })

  it('a hold asked again (held or accepted already) is told; none, a refused one, a spent one or one after the run is not', async () => {
    for (const status of ['held', 'accepted']) {
      const onHold = vi.fn()
      const r = rig({ 'firstTips:hold': { ...HOLD, status } })
      await holdFirstTip(r.deps, input({ onHold }))
      expect(onHold).toHaveBeenCalledTimes(1)
    }
    const cases: [Answer, boolean][] = [
      [refused('HOLD_LIVE'), true],
      [{ ...HOLD, status: 'failed' }, true],
      [{ ...HOLD, lifeMs: 0 }, true],
      [HOLD, false],
    ]
    for (const [hold, mine] of cases) {
      const onHold = vi.fn()
      const r = rig({
        'firstTips:hold': hold,
        'firstTips:release': { status: 'failed' },
      })
      // The run goes on until the hold is asked for; with `mine` false it
      // ends while the hold's answer is on its way.
      await holdFirstTip(
        r.deps,
        input({ onHold, mine: () => mine || r.calls.length === 0 })
      )
      expect(onHold).not.toHaveBeenCalled()
    }
  })
})

describe('releaseHeld', () => {
  const held = { holdId: 'h1', writer: 'GWRITER', leafHash: 'leaf-1' }

  it('answers what the server did, and forgets the leaf only of a hold never accepted', async () => {
    const cases: [unknown, string, number][] = [
      [{ status: 'failed' }, 'released', 1],
      [{ status: 'failed', failure: 'TAB_NOT_ACCEPTED' }, 'unknown', 0],
      [refused('HOLD_NOT_FOUND'), 'unknown', 0],
      [{ status: 'accepted' }, 'accepted', 0],
      [new Error('timeout'), 'unknown', 0],
      [refused('UNAUTHENTICATED'), 'unknown', 0],
      [{ status: 'held' }, 'unknown', 0],
    ]
    for (const [answer, end, forgot] of cases) {
      const r = rig({ 'firstTips:release': answer })
      expect(await releaseHeld(r.deps, held)).toBe(end)
      expect(r.forgotten).toHaveLength(forgot)
    }
  })
})

describe('heldEnd', () => {
  const held: HeldFirstTip = {
    holdId: 'h1',
    requestId: 'req-1',
    endsAt: 600_000,
    writer: 'GWRITER',
    leafHash: 'leaf-1',
  }

  it('reads until accepted, often at first and then less', async () => {
    const r = rig({
      'firstTips:state': (_: unknown) =>
        r.calls.length > 30 ? { status: 'accepted' } : { status: 'held' },
    })
    expect(await heldEnd(r.deps, held)).toBe('accepted')
    const steps = (r.deps.sleep as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => c[0]
    )
    const fast = HELD_FAST_READS_FOR_MS / HELD_READ_MS
    expect(steps.slice(0, fast)).toEqual(Array(fast).fill(HELD_READ_MS))
    expect(steps.slice(fast)).toEqual(
      Array(steps.length - fast).fill(HELD_SLOW_READ_MS)
    )
  })

  it('a closed receipt goes to the shell to report the outcome without a new signature', async () => {
    const r = rig({
      'firstTips:state': { status: 'failed', failure: 'TAB_NOT_ACCEPTED' },
    })
    expect(await heldEnd(r.deps, held)).toBe('ended')
    expect(r.names()).toEqual(['firstTips:state'])
    expect(r.forgotten).toHaveLength(0)
  })

  it('a missing hold can still resolve and only a committed failure ends it', async () => {
    const r = rig({ 'firstTips:state': [null, { status: 'failed' }] })
    expect(await heldEnd(r.deps, held)).toBe('failed')
    expect(r.names()).toEqual(['firstTips:state', 'firstTips:state'])
  })

  it('no answer is read again', async () => {
    const r = rig({
      'firstTips:state': [new Error('timeout'), { status: 'accepted' }],
    })
    expect(await heldEnd(r.deps, held)).toBe('accepted')
    expect(r.names()).toEqual(['firstTips:state', 'firstTips:state'])
  })

  it('still unsigned: let go, or accepted first', async () => {
    const r = rig({
      'firstTips:state': { status: 'unsigned' },
      'firstTips:release': { status: 'failed' },
    })
    expect(await heldEnd(r.deps, held)).toBe('failed')
    const s = rig({
      'firstTips:state': { status: 'unsigned' },
      'firstTips:release': { status: 'accepted' },
    })
    expect(await heldEnd(s.deps, held)).toBe('accepted')
    const u = rig({
      'firstTips:state': [{ status: 'unsigned' }, { status: 'accepted' }],
      'firstTips:release': new Error('timeout'),
    })
    expect(await heldEnd(u.deps, held)).toBe('accepted')
  })

  it('ended once this page’s clock passes the hold’s end, read or not', async () => {
    const r = rig({ 'firstTips:state': { status: 'held' } })
    expect(await heldEnd(r.deps, held)).toBe('ended')
    const steps = (r.deps.sleep as ReturnType<typeof vi.fn>).mock.calls
    // The last wait stops just past the end.
    expect(steps.reduce((sum, [ms]) => sum + (ms as number), 0)).toBe(
      held.endsAt + 1
    )
    const s = rig({ 'firstTips:state': { status: 'held' } })
    s.at(held.endsAt + 1)
    expect(await heldEnd(s.deps, held)).toBe('ended')
    expect(s.calls).toEqual([])
  })

  it('a run that ended stops the wait', async () => {
    const stop = new AbortController()
    const r = rig({
      'firstTips:state': () => {
        stop.abort()
        return { status: 'held' }
      },
    })
    expect(await heldEnd(r.deps, held, stop.signal)).toBe('ended')
    expect(r.calls).toHaveLength(1)
  })
})

// A server that cannot tell the end of a tip yet says so with a word of its
// own. A page that does not know the word reads on, as with no answer.
describe.each(['not-yet', 'not-here', 'a-later-word'])(
  'a hold the server answers with "%s"',
  (status) => {
    const held: HeldFirstTip = {
      holdId: 'h1',
      requestId: 'req-1',
      endsAt: 600_000,
      writer: 'GWRITER',
      leafHash: 'leaf-1',
    }
    /** All that a page does in one wait. */
    const wait = async (answers: Answer[]) => {
      const r = rig({ 'firstTips:state': answers })
      const end = await heldEnd(r.deps, held)
      const slept = (r.deps.sleep as ReturnType<typeof vi.fn>).mock.calls.map(
        (c) => c[0]
      )
      return { end, slept, names: r.names(), forgotten: r.forgotten }
    }

    it('is read on to the end of its life, as with no row, and never let go', async () => {
      const seen = await wait([{ status }])
      expect(seen).toEqual(await wait([null]))
      expect(seen.end).toBe('ended')
      expect(new Set(seen.names)).toEqual(new Set(['firstTips:state']))
      expect(seen.forgotten).toEqual([])
    })

    it.each(['accepted', 'failed'])(
      'is followed to a later "%s"',
      async (later) => {
        const seen = await wait([{ status }, { status }, { status: later }])
        expect(seen).toEqual(await wait([null, null, { status: later }]))
        expect(seen.end).toBe(later)
        expect(seen.names).toHaveLength(3)
      }
    )

    it('gives no answer to a release, and its signed leaf stays', async () => {
      const r = rig({ 'firstTips:release': { status } })
      expect(await releaseHeld(r.deps, held)).toBe('unknown')
      expect(r.forgotten).toEqual([])
    })

    it('is left alone after a hold whose answer was lost', async () => {
      const r = rig({
        'firstTips:hold': new Error('timeout'),
        'firstTips:state': { status },
      })
      expect(await holdFirstTip(r.deps, input())).toBeNull()
      expect(r.names()).toEqual(['firstTips:hold', 'firstTips:state'])
      expect(sign.calls).toEqual([])
    })
  }
)

describe('the hold’s life is counted on the page’s own clock', () => {
  const SERVER_NOW = 1_800_000_000_000
  const LIFE = 600_000
  const MIN15 = 15 * 60_000

  it.each([
    ['15 minutes ahead', MIN15],
    ['15 minutes behind', -MIN15],
    ['right', 0],
  ])(
    'a page clock %s waits the hold’s whole life from its answer, and reads the acceptance',
    async (_name, skew) => {
      const r = rig({
        'firstTips:hold': {
          ...HOLD,
          expiresAt: SERVER_NOW + LIFE,
          lifeMs: LIFE,
        },
        'firstTips:sign': { status: 'held' },
        // Accepted 40 s into the wait, as the gift lands.
        'firstTips:state': () =>
          clockNow() - answered >= 40_000
            ? { status: 'accepted' }
            : { status: 'held' },
      })
      const clockNow = () => r.deps.now!()
      r.at(SERVER_NOW + skew)
      const answered = SERVER_NOW + skew
      const held = (await holdFirstTip(r.deps, input()))!
      expect(held.endsAt).toBe(answered + LIFE)
      expect(await heldEnd(r.deps, held)).toBe('accepted')
    }
  )

  it.each([
    ['15 minutes ahead', MIN15],
    ['15 minutes behind', -MIN15],
  ])(
    'a page clock %s ends the wait only when the life has passed on its own count',
    async (_name, skew) => {
      const r = rig({
        'firstTips:hold': {
          ...HOLD,
          expiresAt: SERVER_NOW + LIFE,
          lifeMs: LIFE,
        },
        'firstTips:sign': { status: 'held' },
        'firstTips:state': { status: 'held' },
      })
      r.at(SERVER_NOW + skew)
      const held = (await holdFirstTip(r.deps, input()))!
      expect(await heldEnd(r.deps, held)).toBe('ended')
      expect(r.deps.now!()).toBe(SERVER_NOW + skew + LIFE + 1)
      // Read all along: more reads than the slow pace alone gives over the
      // whole life, so never cut short by the server's own end time.
      expect(
        r.names().filter((n) => n === 'firstTips:state').length
      ).toBeGreaterThan(LIFE / HELD_SLOW_READ_MS)
    }
  )

  it('a hold answered with no life left is let go, not signed', async () => {
    for (const lifeMs of [0, undefined]) {
      const r = rig({
        'firstTips:hold': { ...HOLD, lifeMs },
        'firstTips:release': { status: 'failed' },
      })
      expect(await holdFirstTip(r.deps, input())).toBeNull()
      expect(r.names()).toEqual(['firstTips:hold', 'firstTips:release'])
      expect(sign.calls).toHaveLength(0)
    }
  })
})

describe('the writer the page signs for', () => {
  it('is the page’s own writer, never the writer the hold names, on its own and not through the article', async () => {
    // The server's hold names another writer; the page's bounds keep its
    // own. The article derived for the page's writer is the same either
    // way here, so only the writer bound itself can refuse the hold.
    bounds.answer = {
      maxAmount: BigInt(10),
      minAmount: BigInt(8),
      writer: 'GPAGEWRITER',
    }
    const r = rig({
      'firstTips:hold': { ...HOLD, writer: 'GOTHERWRITER' },
      'firstTips:sign': { status: 'held' },
    })
    await holdFirstTip(r.deps, input({ payTo: 'GPAGEWRITER' }))
    expect(sign.calls).toHaveLength(1)
    expect(sign.calls[0]!.deps.writer).toBe('GPAGEWRITER')
    expect(sign.calls[0]!.deps.writer).not.toBe('GOTHERWRITER')
  })
})
