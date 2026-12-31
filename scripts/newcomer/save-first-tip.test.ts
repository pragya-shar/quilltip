import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
      if (sign.answer === 'throw') throw new Error('bad receipt')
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
  saveFirstTip,
  type SavedTipDeps,
} from '@/components/newcomer/live/savedTip'
import { FIRST_TIP_FOR_MS } from '@/lib/payments/firstTipRequest'

/**
 * A first tip saved by its page (components/newcomer/live/savedTip.ts): what
 * each server answer, or no answer, becomes for the sheet; one request, one
 * signature; and nothing said to be saved, or not saved, that may be wrong.
 */

const SCOPE = { tabContractId: 'CTAB', readerAddress: 'GREADER' }
const TIP = {
  requestId: 'req-1',
  articleId: 'a1',
  amountCents: 100,
  highlight: null,
}
const ENDS = 600_000
const PRESSED = 5_000
const FIXED = {
  status: 'unsigned',
  reason: null,
  signed: false,
  requestId: 'req-1',
  tabContractId: 'CTAB',
  readerAddress: 'GREADER',
  writer: 'GWRITER',
  keyId: 0,
  seq: 1,
  cumulativeBefore: '0',
  amount: '9',
  receipt: { seq: 1 },
  leafHashes: ['leaf-1'],
  existing: null,
  endsAt: ENDS,
}
const SAVED = { status: 'saved', endsAt: ENDS }
const refused = (code: string) =>
  Object.assign(new Error(code), { data: { code } })
const LOST = new Error('timeout')

type Call = 'save' | 'sign' | 'drop'

/** The server as the page calls it: each call's answers in turn, the last
 * one kept. */
function rig(answers: Partial<Record<Call, unknown[]>> = {}) {
  const queues: Record<Call, unknown[]> = {
    save: [FIXED],
    sign: [SAVED],
    drop: [{ status: 'ended' }],
    ...answers,
  }
  const calls: [Call, Record<string, unknown>][] = []
  const forgotten: unknown[][] = []
  const answer = (name: Call) => async (args: unknown) => {
    calls.push([name, args as Record<string, unknown>])
    const queue = queues[name]
    const next = queue.length > 1 ? queue.shift() : queue[0]
    if (next instanceof Error) throw next
    return next
  }
  const deps: SavedTipDeps = {
    save: answer('save'),
    sign: answer('sign'),
    drop: answer('drop'),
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
    now: () => PRESSED,
  }
  return { deps, calls, forgotten, names: () => calls.map(([name]) => name) }
}

const input = (over: Partial<Parameters<typeof saveFirstTip>[1]> = {}) => ({
  tip: TIP,
  devicePublicKey: 'ab'.repeat(32),
  extractable: false,
  priceUsd: 0.12,
  pressedAt: PRESSED,
  payTo: 'GWRITER',
  mine: () => true,
  ...over,
})
const LEAF = [SCOPE, 0, 'GWRITER', 'req-1', { seq: 1, leafHash: 'leaf-1' }]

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

describe('a tip saved by its page', () => {
  it('is fixed by the server, signed within the page’s bounds, and kept until the server’s end', async () => {
    const r = rig()
    expect(await saveFirstTip(r.deps, input())).toEqual({
      ok: true,
      endsAt: ENDS,
    })
    expect(r.calls).toEqual([
      [
        'save',
        {
          devicePublicKey: 'ab'.repeat(32),
          extractable: false,
          tip: TIP,
        },
      ],
      ['sign', { requestId: 'req-1', signature: 'sig-1' }],
    ])
    expect(ids.calls).toEqual([['GWRITER', 'ref:a1']])
    expect(bounds.calls[0]).toEqual([
      {
        amountCents: 100,
        priceUsd: 0.12,
        priceToken: 'CTOKEN',
        payTo: 'GWRITER',
      },
      { tokenContractId: 'CTOKEN' },
      null,
      5_000,
    ])
    const { deps, prepared } = sign.calls[0]!
    expect(prepared).toMatchObject({
      prepareId: 'req-1',
      keyId: 0,
      seq: 1,
      cumulativeBefore: '0',
      amount: '9',
      expiresAt: ENDS,
    })
    expect(deps).toMatchObject({
      tabContractId: 'CTAB',
      readerAddress: 'GREADER',
      maxAmount: BigInt(10),
      minAmount: BigInt(8),
      writer: 'GWRITER',
      keyId: 0,
      articleId: 'ab01',
    })
    // The key the gift registers, by its public key: it has no number yet.
    expect(await (deps.keys as { get(): Promise<unknown> }).get()).toEqual({
      id: 'device-key',
    })
    expect(r.forgotten).toEqual([])
  })

  it.each([
    [
      'no token in this build',
      {},
      'save-closed',
      (): void => void (bounds.token = ''),
    ],
    ['no payout address', { payTo: null }, 'article', () => {}],
    ['no price', { priceUsd: null }, 'price', () => {}],
    ['a price of nothing', { priceUsd: 0 }, 'price', () => {}],
    [
      'a price this browser will not sign at',
      {},
      'price',
      (): void => void (bounds.answer = { refused: 'price-moved' }),
    ],
    [
      'a writer with no article id',
      {},
      'article',
      (): void => void (ids.fail = true),
    ],
  ] as const)('%s: refused here, and nothing is asked', async (...one) => {
    const [, over, reason, arrange] = one
    arrange()
    const r = rig()
    expect(await saveFirstTip(r.deps, input(over))).toEqual({
      ok: false,
      reason,
    })
    expect(r.calls).toEqual([])
  })

  it('no key here, or none that can be read: refused, and nothing is asked', async () => {
    for (const key of [
      async () => null,
      async () => {
        throw new Error('storage')
      },
    ]) {
      const r = rig()
      r.deps.keys = { getByPublicKey: key } as never
      expect(await saveFirstTip(r.deps, input())).toEqual({
        ok: false,
        reason: 'device',
      })
      expect(r.calls).toEqual([])
    }
  })

  it('the account’s address could not be read, or the run is over: nothing is asked', async () => {
    const r = rig()
    r.deps.scope = Promise.reject(new Error('offline'))
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'unknown' })
    const s = rig()
    expect(await saveFirstTip(s.deps, input({ mine: () => false }))).toEqual({
      ok: 'unknown',
    })
    expect([...r.calls, ...s.calls]).toEqual([])
  })
})

describe('an answer that did not come', () => {
  it('is asked for once more with the same request, and saves one tip', async () => {
    const r = rig({ save: [LOST, FIXED], sign: [LOST, SAVED] })
    expect(await saveFirstTip(r.deps, input())).toEqual({
      ok: true,
      endsAt: ENDS,
    })
    expect(r.names()).toEqual(['save', 'save', 'sign', 'sign'])
    expect(r.calls[1]).toEqual(r.calls[0])
    expect(r.calls[3]).toEqual(r.calls[2])
    // One signature, sent twice.
    expect(sign.calls).toHaveLength(1)
  })

  it('twice: it may be saved, and nothing here is undone', async () => {
    const r = rig({ save: [LOST] })
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'unknown' })
    expect(r.names()).toEqual(['save', 'save'])
    const s = rig({ sign: [LOST] })
    expect(await saveFirstTip(s.deps, input())).toEqual({ ok: 'unknown' })
    expect(s.names()).toEqual(['save', 'sign', 'sign'])
    expect(s.forgotten).toEqual([])
  })

  it('is not asked for again once the run is over', async () => {
    const r = rig({ save: [LOST, FIXED] })
    const mine = (): boolean => r.calls.length === 0
    expect(await saveFirstTip(r.deps, input({ mine }))).toEqual({
      ok: 'unknown',
    })
    expect(r.names()).toEqual(['save'])
    const s = rig({ sign: [LOST, SAVED] })
    const until = (): boolean => !s.names().includes('sign')
    expect(await saveFirstTip(s.deps, input({ mine: until }))).toEqual({
      ok: 'unknown',
    })
    expect(s.names()).toEqual(['save', 'sign'])
  })
})

describe('the same press asked again', () => {
  it.each([
    ['saved', { ...FIXED, status: 'saved' }, { ok: true, endsAt: ENDS }],
    ['sent', { ...FIXED, status: 'sent' }, { ok: 'over' }],
    [
      'dropped since',
      { ...FIXED, status: 'ended', signed: true, reason: 'dropped' },
      { ok: 'over', ended: 'dropped' },
    ],
    [
      'ended with no reason named',
      { ...FIXED, status: 'ended', signed: true, reason: null },
      { ok: 'over', ended: 'other' },
    ],
    [
      'never signed in its minutes',
      { ...FIXED, status: 'ended', signed: false, reason: 'expired' },
      { ok: 'lapsed' },
    ],
  ] as const)('%s: nothing is signed again', async (_, fixed, result) => {
    const r = rig({ save: [fixed] })
    expect(await saveFirstTip(r.deps, input())).toEqual(result)
    expect(r.names()).toEqual(['save'])
    expect(sign.calls).toEqual([])
  })
})

describe('the press that a save names', () => {
  const press = { id: 'press-2', names: ['press-1'], first: 'press-1' }

  it('is sent with the tip: its own name, its first press and the other id, and no number', async () => {
    const r = rig()
    await saveFirstTip(
      r.deps,
      input({ tip: { ...TIP, press, replaces: 'req-0' } })
    )
    expect(r.calls[0]![1].tip).toEqual({
      ...TIP,
      pressId: 'press-2',
      firstPressId: 'press-1',
      replacesRequestId: 'req-0',
    })
  })

  it('its id is an old one: nothing was saved, and the present number is passed on', async () => {
    const old = Object.assign(refused('TAB_OLD_ID'), {
      data: { code: 'TAB_OLD_ID', tipRevision: 'present:4' },
    })
    const r = rig({ save: [LOST, old] })
    expect(await saveFirstTip(r.deps, input())).toEqual({
      ok: 'old-id',
      tipRevision: 'present:4',
    })
    expect(r.names()).toEqual(['save', 'save'])
    expect(sign.calls).toEqual([])
  })

  it.each([
    ['an old id with no number beside it', refused('TAB_OLD_ID')],
    [
      'the site of an earlier release, which does not know the names',
      Object.assign(new Error('Bad request'), { status: 400 }),
    ],
  ])('%s: cannot be saved now, asked once', async (_name, answer) => {
    const r = rig({ save: [answer] })
    expect(await saveFirstTip(r.deps, input())).toEqual({
      ok: false,
      reason: 'save-closed',
    })
    expect(r.calls.filter(([name]) => name === 'sign')).toEqual([])
  })

  it('a site that could not reach the server is no answer', async () => {
    const r = rig({ save: [Object.assign(new Error('x'), { status: 502 })] })
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'unknown' })
    expect(r.names()).toEqual(['save', 'save'])
  })
})

describe('a refusal, as the sheet names it', () => {
  it.each([
    ['SAVED_TIP_LIMIT', 'save-limit'],
    ['SAVED_TIP_LIVE', 'already-saved'],
    ['TAB_FIRST_TIP_HELD', 'already-saved'],
    ['SAVED_TIP_NOT_FIRST', 'not-first'],
    ['PRACTICE_NOT_PASSKEY', 'not-passkey'],
    ['TAB_KEY_UNPROTECTED', 'key-unprotected'],
    ['TAB_PRICE_UNAVAILABLE', 'price'],
    ['SIGN_IN_AGAIN', 'sign-in-again'],
    ['UNAUTHENTICATED', 'sign-in-again'],
    ['WRONG_ACCOUNT', 'reader-changed'],
    ['TAB_ARTICLE_UNKNOWN', 'article'],
    ['TAB_ARTICLE_NOT_REGISTERED', 'article'],
    ['TAB_ARTICLE_HAS_SPLITS', 'article'],
    ['TAB_WRITER_UNVERIFIED', 'article'],
    ['TAB_SELF_TIP', 'article'],
    ['INVALID_PREPARE', 'article'],
    ['SAVED_TIP_CLOSED', 'save-closed'],
    ['SOMETHING_NEW', 'save-closed'],
  ])('%s: %s, asked once and nothing signed', async (code, reason) => {
    const r = rig({ save: [refused(code)] })
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: false, reason })
    expect(r.names()).toEqual(['save'])
    expect(sign.calls).toEqual([])
  })

  it.each([
    ['throw', 'device'],
    [{ kind: 'retry_prepare', reason: 'concurrent_update' }, 'save-closed'],
    [{ kind: 'stop', reason: 'above_limit' }, 'price'],
    [{ kind: 'stop', reason: 'below_limit' }, 'price'],
    [{ kind: 'stop', reason: 'wrong_writer' }, 'article'],
    [{ kind: 'stop', reason: 'wrong_article' }, 'article'],
    [{ kind: 'stop', reason: 'wrong_tab' }, 'save-closed'],
  ])(
    'a receipt this browser does not sign (%j): %s, and it is dropped',
    async (answer, reason) => {
      sign.answer = answer
      // The drop itself may fail: the server lets it go by itself.
      for (const drop of [{ status: 'ended' }, LOST]) {
        const r = rig({ drop: [drop] })
        expect(await saveFirstTip(r.deps, input())).toEqual({
          ok: false,
          reason,
        })
        expect(r.names()).toEqual(['save', 'drop'])
        expect(r.calls[1]![1]).toEqual({ requestId: 'req-1' })
      }
    }
  )

  it('the run is over before the signature leaves: dropped, and nothing is said', async () => {
    const r = rig()
    // Until the receipt is signed.
    const mine = () => sign.calls.length === 0
    expect(await saveFirstTip(r.deps, input({ mine }))).toEqual({
      ok: 'unknown',
    })
    expect(r.names()).toEqual(['save', 'drop'])
    // Until the receipt is there: nothing is signed.
    const s = rig()
    sign.calls.length = 0
    const until = (): boolean => s.calls.length === 0
    expect(await saveFirstTip(s.deps, input({ mine: until }))).toEqual({
      ok: 'unknown',
    })
    expect(sign.calls).toEqual([])
    expect(s.names()).toEqual(['save'])
  })

  it('a refused signature is not saved, for certain: its leaf here goes too', async () => {
    const r = rig({ sign: [refused('SAVED_TIP_CLOSED')] })
    expect(await saveFirstTip(r.deps, input())).toEqual({
      ok: false,
      reason: 'save-closed',
    })
    expect(r.names()).toEqual(['save', 'sign'])
    expect(r.forgotten).toEqual([LEAF])
  })

  it('a sign-in asked for at the signature: the same tip is signed again after it', async () => {
    const r = rig({ sign: [refused('SIGN_IN_AGAIN')] })
    expect(await saveFirstTip(r.deps, input())).toEqual({
      ok: false,
      reason: 'sign-in-again',
    })
    expect(r.forgotten).toEqual([])
  })

  it('sent before this page heard that it was saved', async () => {
    const r = rig({ sign: [{ status: 'sent' }] })
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'over' })
    expect(r.forgotten).toEqual([])
  })

  it.each([
    ['article-gone', 'article'],
    ['text-changed', 'article'],
    ['payout-changed', 'article'],
    ['price', 'price'],
    ['signed-out', 'sign-in-again'],
    ['reset', 'save-closed'],
  ])('ended (%s) as it was signed: %s', async (why, reason) => {
    const r = rig({ sign: [{ status: 'ended', reason: why }] })
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: false, reason })
    expect(r.forgotten).toEqual([LEAF])
  })

  it('signed after its minutes were over: a new request starts afresh', async () => {
    const r = rig({ sign: [{ status: 'ended', reason: 'expired' }] })
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'lapsed' })
  })
})

describe('the browser’s note of it, for a sign-out the server never hears of', () => {
  const NOTE = 'quilltip:saved-tip:req-1'
  let kept: Map<string, string>
  beforeEach(() => {
    kept = new Map()
    vi.stubGlobal('window', {
      localStorage: {
        get length() {
          return kept.size
        },
        key: (i: number) => [...kept.keys()][i] ?? null,
        getItem: (k: string) => kept.get(k) ?? null,
        setItem: (k: string, v: string) => void kept.set(k, v),
        removeItem: (k: string) => void kept.delete(k),
      },
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  /** Whether it was there as each call left the page. */
  function watched(answers: Parameters<typeof rig>[0] = {}) {
    const r = rig(answers)
    const there: Partial<Record<Call, boolean>> = {}
    for (const name of ['save', 'sign'] as const) {
      const call = r.deps[name] as (args: never) => Promise<unknown>
      r.deps[name] = ((args: never) => {
        there[name] = kept.has(NOTE)
        return call(args)
      }) as never
    }
    return { ...r, there }
  }

  it('is there before the tip is asked for, and stays once it is saved', async () => {
    const r = watched()
    expect((await saveFirstTip(r.deps, input())).ok).toBe(true)
    expect(r.there).toEqual({ save: true, sign: true })
    expect([...kept.keys()]).toEqual([NOTE])
  })

  it.each([
    ['the save', { save: [LOST] }],
    ['the signature', { sign: [LOST] }],
  ])('stays with no answer to %s: the tip may be there', async (_, answers) => {
    const r = watched(answers)
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'unknown' })
    expect(kept.has(NOTE)).toBe(true)
  })

  it('goes with a refusal of the first ask, and when this browser does not sign', async () => {
    const r = watched({ save: [refused('SAVED_TIP_LIMIT')] })
    expect((await saveFirstTip(r.deps, input())).ok).toBe(false)
    expect([r.there, kept.size]).toEqual([{ save: true }, 0])
    sign.answer = { kind: 'stop', reason: 'above_limit' }
    expect((await saveFirstTip(watched().deps, input())).ok).toBe(false)
    expect(kept.size).toBe(0)
  })

  it('stays with a refusal after an ask that had no answer: that one may have saved it', async () => {
    await saveFirstTip(watched({ sign: [LOST] }).deps, input())
    for (const over of [
      { answers: { save: [refused('UNAUTHENTICATED')] }, input: input() },
      // Refused here, before anything is asked.
      { answers: {}, input: input({ priceUsd: null }) },
    ]) {
      const r = watched(over.answers)
      expect((await saveFirstTip(r.deps, over.input)).ok).toBe(false)
      expect(kept.has(NOTE)).toBe(true)
    }
    // The signature's first ask lost, its second refused: the same.
    kept.clear()
    const s = watched({ sign: [LOST, refused('UNAUTHENTICATED')] })
    expect((await saveFirstTip(s.deps, input())).ok).toBe(false)
    expect(kept.has(NOTE)).toBe(true)
  })

  it.each([
    ['sent', { ...FIXED, status: 'sent' }],
    ['ended', { ...FIXED, status: 'ended', signed: true, reason: 'price' }],
    ['never signed', { ...FIXED, status: 'ended', signed: false }],
  ])(
    'goes with the server’s word that the tip is over (%s)',
    async (_, fixed) => {
      await saveFirstTip(watched({ sign: [LOST] }).deps, input())
      await saveFirstTip(watched({ save: [fixed] }).deps, input())
      expect(kept.size).toBe(0)
      for (const last of [
        { status: 'sent' },
        { status: 'ended', reason: 'price' },
        { status: 'ended', reason: 'expired' },
      ]) {
        await saveFirstTip(watched({ sign: [last] }).deps, input())
        expect(kept.size).toBe(0)
      }
    }
  )

  /**
   * The phone sleeps while one answer is on its way: the page hears it, or
   * hears that it was lost, `ms` after the press. No timer of the page ran.
   */
  function slept(
    during: Call | 'signature',
    ms: number,
    answers: Parameters<typeof rig>[0] = {}
  ) {
    const r = watched(answers)
    let now = PRESSED
    r.deps.now = () => now
    if (during === 'signature') {
      const kind = sign.answer
      sign.answer = {
        get kind() {
          now = PRESSED + ms
          return (kind as { kind: string }).kind
        },
        submit: { signature: 'sig-1' },
      }
    } else {
      const call = r.deps[during] as (args: never) => Promise<unknown>
      r.deps[during] = (async (args: never) => {
        const heard = await call(args).then(
          (value) => () => value,
          (error) => () => {
            throw error
          }
        )
        now = PRESSED + ms
        return heard()
      }) as never
    }
    return r
  }
  const OLD = FIRST_TIP_FOR_MS

  it.each([
    ['the save', 'save', {}],
    ['the lost first save', 'save', { save: [LOST, FIXED] }],
    ['the signature of the page', 'signature', {}],
    ['the sign', 'sign', {}],
    ['the lost first sign', 'sign', { sign: [LOST, SAVED] }],
  ] as const)(
    'a second under four minutes, asleep in %s: saved once',
    async (_, during, answers) => {
      const r = slept(during, OLD - 1_000, answers as never)
      expect(await saveFirstTip(r.deps, input())).toEqual({
        ok: true,
        endsAt: ENDS,
      })
      expect(sign.calls).toHaveLength(1)
      expect(r.names()).not.toContain('drop')
      expect(kept.has(NOTE)).toBe(true)
    }
  )

  it.each([
    ['four minutes old', PRESSED - OLD],
    ['made after the time the clock shows now', PRESSED + 1],
  ])('a press %s asks for nothing', async (_, pressedAt) => {
    const r = watched()
    expect(await saveFirstTip(r.deps, input({ pressedAt }))).toEqual({
      ok: 'old',
    })
    expect(r.calls).toEqual([])
    expect(kept.size).toBe(0)
  })

  it.each([
    ['the save was heard late', { save: [FIXED] }],
    ['the save was lost: it may have fixed the tip', { save: [LOST, FIXED] }],
  ])('%s: nothing is signed, and what was fixed goes', async (_, answers) => {
    const r = slept('save', OLD, answers)
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'old' })
    expect(r.names()).toEqual(['save', 'drop'])
    expect(r.calls[1]![1]).toEqual({ requestId: 'req-1' })
    expect(sign.calls).toEqual([])
    expect(kept.size).toBe(0)
  })

  it('old by the time its key would sign: nothing is signed, and what was fixed goes', async () => {
    const r = watched()
    let now = PRESSED + OLD - 1
    r.deps.now = () => now
    sign.answer = { kind: 'press_old' }
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'old' })
    expect(r.names()).toEqual(['save', 'drop'])
    expect(r.forgotten).toEqual([])
    expect(kept.size).toBe(0)
    // The question the signer gets, directly before the key signs.
    const { pressOld } = sign.calls[0]!.deps as { pressOld: () => boolean }
    expect(pressOld()).toBe(false)
    now = PRESSED + OLD
    expect(pressOld()).toBe(true)
  })

  it('signed in time, and it had not left: it does not leave, and its leaf goes', async () => {
    const r = slept('signature', OLD)
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'old' })
    expect(r.names()).toEqual(['save', 'drop'])
    expect(r.forgotten).toEqual([LEAF])
    expect(kept.size).toBe(0)
  })

  it('the answer to the signature was lost: it is not sent again, and it may be saved', async () => {
    const r = slept('sign', OLD, { sign: [LOST, SAVED] })
    expect(await saveFirstTip(r.deps, input())).toEqual({ ok: 'unknown' })
    expect(r.names()).toEqual(['save', 'sign'])
    expect(r.forgotten).toEqual([])
    expect(kept.has(NOTE)).toBe(true)
  })

  it.each([
    ['the save', 'save', { save: [{ ...FIXED, status: 'saved' }] }],
    ['the sign', 'sign', {}],
  ] as const)(
    'saved in time, and heard late from %s: it stays saved',
    async (_, during, answers) => {
      const r = slept(during, 20 * OLD, answers as never)
      expect(await saveFirstTip(r.deps, input())).toEqual({
        ok: true,
        endsAt: ENDS,
      })
      expect(r.names()).not.toContain('drop')
      expect(kept.has(NOTE)).toBe(true)
    }
  )

  it('an old press after an ask that had no answer: not known, and nothing is undone', async () => {
    await saveFirstTip(watched({ sign: [LOST] }).deps, input())
    // Old before it asks; and old by the time the server's answer is heard.
    const r = watched()
    expect(
      await saveFirstTip(r.deps, input({ pressedAt: PRESSED - OLD }))
    ).toEqual({ ok: 'unknown' })
    expect(r.calls).toEqual([])
    sign.calls.length = 0
    for (const [during, names] of [
      ['save', ['save']],
      ['signature', ['save']],
    ] as const) {
      const s = slept(during, OLD)
      expect(await saveFirstTip(s.deps, input())).toEqual({ ok: 'unknown' })
      expect(s.names()).toEqual(names)
      expect(s.forgotten).toEqual([])
    }
    expect(kept.has(NOTE)).toBe(true)
  })
})
