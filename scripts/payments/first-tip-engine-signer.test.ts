// @vitest-environment happy-dom
/**
 * A handed first tip through the real `PaymentsEngine` and the real balance
 * signer together, with a stand-in tab server: the bar's controller sends
 * the tip with the price its press was made at (`tip({ pressPriceUsd })`),
 * the engine writes that price on the tip's entry, and the signer judges the
 * signature against it. The price three times over since the press: refused
 * before anything is signed, nothing moves. A small move inside the press's
 * bounds: signed and accepted.
 */
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import {
  PaymentsEngine,
  forgetEngineMemory,
} from '../../components/payments/PaymentsEngine'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import { FIRST_TIP_FOR_MS, clocksNow } from '../../lib/payments/firstTipRequest'
import { leftTips } from '../../lib/payments/leftTips'
import { centsToBaseUnits } from '../../lib/payments/money'
import type {
  FirstTipRequest,
  TipController,
  TipTarget,
} from '../../lib/payments/types'
import { createSessionKeyStore } from '../../lib/stellar/v2/tab'
import { articleId, articleRef } from '../../lib/stellar/v2/ids'
import { bytesToHex } from '../../lib/stellar/v2/tab/bytes'
import {
  FakeTabServer,
  PASSPHRASE,
  READER,
  SCOPE,
  TAB,
  WRITER_G,
} from '../tab/helpers'
import { tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
import { noOtherTips } from './otherTips'
import { pressNow } from './pressNow'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

// The testnet native token: the build's token with no override.
const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
/** XLM's price in USD when the reader pressed. */
const PRESSED = 0.121279
const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>

const world = vi.hoisted(() => ({
  user: 'reader-1',
  /** XLM's price in USD now: the session's, and the server's prepare. */
  priceNow: 0,
  publicKey: '',
  server: null as unknown as {
    prepare: (input: {
      keyId: number
      amount: bigint
      writer: string
      articleId: string
    }) => object
    submit: (args: unknown) => unknown
    prepareAgain: (prepareId: string) => { prepareId: string }
    accepted: Map<string, unknown>
  },
  /** What the server already prepared for a request before the press (the
   * gift's ask), and the requests whose prepare has ended there. */
  made: new Map<string, string>(),
  ended: new Set<string>(),
  /** Each request the page asked a prepare for, with the one it replaces. */
  asked: [] as string[][],
  calls: { prepare: 0, submit: 0 },
  readers: [] as unknown[],
  /** The next this many submits are refused as expired, as the server
   * refuses a prepare older than 5 minutes. */
  expiredSubmits: 0,
  releases: [] as { requestId: string; prepareId: string }[],
  /** Each voucher submitted, in order, as sent. */
  vouchers: [] as string[],
  /** The receipt's article, as Core derives it for the page's writer. */
  article: '',
  writer: '',
}))

const session = () => ({
  userId: world.user,
  sessionId: `session-${world.user}`,
  accountAddress: READER,
  network: 'testnet',
  wallet: { address: READER, verifiedAt: 1 },
  prices: [{ token: 'xlm', usd: world.priceNow, at: Date.now() }],
  ledger: { sequence: 100, closedAt: Date.now() },
  settlement: { enabled: true, expectedWithinMs: 75_000 },
  status: 'open',
  tokens: [
    {
      token: 'xlm',
      contractId: TOKEN,
      confirmed: '2000000000',
      outstanding: '0',
      available: '2000000000',
      availableCents: 2500,
    },
  ],
  availableCents: 2500,
  pendingCents: 0,
  limits: {
    perTipCents: 500,
    dailyCents: 500,
    acceptedDay: '2026-12-01',
    acceptedTodayCents: 0,
    minTipCents: 10,
    quickTipMaxCents: 500,
    defaultTipCents: 100,
  },
  devices: [
    {
      keyId: 1,
      publicKey: world.publicKey,
      granted: true,
      revoked: false,
      validUntilLedger: 1_000_000,
    },
  ],
  comparesTips: true,
  recentRequestIds: [],
  onChain: true,
})

let cachedSession: unknown = null
// Stable answers, as Convex gives: the same object until the data changes.
const stable = vi.hoisted(() => ({
  auth: { isAuthenticated: true, isLoading: false },
  accepted: [] as string[],
  context: { tippable: true, reason: null, ownArticle: false },
  page: { results: [], status: 'Exhausted', loadMore: () => {} },
  /** The server's read of this reader's recent tips. */
  recent: undefined as unknown,
}))
vi.mock('convex/react', async () => {
  const { noOtherTips, numberNow } = await import('./otherTips')
  return (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => stable.auth,
    useQuery: (fn: unknown, args: unknown) => {
      if (args === 'skip') return undefined
      const name = getFunctionName(fn as never)
      if (name === 'balance:session') return cachedSession
      if (name === 'balance:acceptedRequests') return stable.accepted
      if (name === 'balance:tipContext') return stable.context
      if (name === 'tabs:recentTipOutcomes') return stable.recent
      return undefined
    },
    usePaginatedQuery: () => stable.page,
    useMutation: (fn: unknown) => {
      const name = getFunctionName(fn as never)
      if (name === 'tabs:prepareTip')
        return async (args: {
          amountCents: number
          keyId: number
          expectedReader: unknown
          requestId: string
          replacesRequestId?: string
          pressId?: string
        }) => {
          world.calls.prepare += 1
          world.readers.push(args.expectedReader)
          const { requestId, replacesRequestId } = args
          world.asked.push(
            replacesRequestId ? [requestId, replacesRequestId] : [requestId]
          )
          if (world.ended.has(requestId))
            throw Object.assign(new Error('TAB_PREPARE_EXPIRED'), {
              data: {
                code: 'TAB_PREPARE_EXPIRED',
                message: 'Expired.',
                tipRevision: numberNow(),
              },
            })
          const others = noOtherTips(args)
          const made = world.made.get(requestId)
          if (made) return { ...world.server.prepareAgain(made), ...others }
          if (replacesRequestId) world.ended.add(replacesRequestId)
          // The server prices the tip at its price now.
          const prepared = world.server.prepare({
            keyId: args.keyId,
            amount: centsToBaseUnits(args.amountCents, world.priceNow),
            writer: world.writer,
            articleId: world.article,
          })
          return { ...prepared, ...others }
        }
      if (name === 'tabs:releasePrepare')
        return async (args: { requestId: string; prepareId: string }) => {
          world.releases.push(args)
          // As the server closes one that was not accepted, signed or not.
          if (world.server.accepted.has(args.prepareId)) return false
          world.ended.add(args.requestId)
          return true
        }
      if (name === 'tabs:submitTip')
        return async (args: unknown) => {
          world.calls.submit += 1
          world.vouchers.push(JSON.stringify(args))
          if (world.expiredSubmits > 0) {
            world.expiredSubmits -= 1
            throw Object.assign(new Error('TAB_PREPARE_EXPIRED'), {
              data: { code: 'TAB_PREPARE_EXPIRED', message: 'Expired.' },
            })
          }
          return world.server.submit(args)
        }
      return async () => {
        throw new Error(`not used here: ${name}`)
      }
    },
  })
})

const line: TipTarget = {
  kind: 'passage',
  articleId: ARTICLE,
  passage: { text: 'Line A', startOffset: 0, endOffset: 6 },
}
const meta = {
  articleTitle: 'An article',
  writerName: 'A writer',
  href: null,
  payTo: WRITER_G,
}

let root: Root | null = null
let detach: (() => void) | null = null
let users = 0

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
  vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', PASSPHRASE)
  vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', '')
  window.localStorage.clear()
  world.user = `reader-${++users}`
  world.calls = { prepare: 0, submit: 0 }
  world.readers = []
  world.expiredSubmits = 0
  world.releases = []
  world.vouchers = []
  world.made = new Map()
  world.ended = new Set()
  world.asked = []
  stable.recent = undefined
  world.writer = WRITER_G
  world.article = bytesToHex(articleId(WRITER_G, articleRef(ARTICLE)))
  // This browser's practice key, which the server lists as key 1.
  const key = await createSessionKeyStore().generate(SCOPE)
  world.publicKey = key.info.publicKey
  world.server = new FakeTabServer(
    new Map([[1, key.info.publicKey]])
  ) as unknown as typeof world.server
})

afterEach(async () => {
  forgetEngineMemory()
  leftTips.clear()
  freshWebLocks()
  await act(async () => root?.unmount())
  root = null
  for (const id of Object.keys(paymentsStore.get().registrations))
    paymentsActions.unregister(id)
  paymentsStore.setAuth('loading')
  paymentsStore.setSession(null)
  detach?.()
  detach = null
  window.localStorage.clear()
  vi.unstubAllEnvs()
  document.body.innerHTML = ''
})

async function handFirstTip(
  priceNow: number,
  first?: (tip: TipController) => FirstTipRequest,
  /** Runs once the control is on the page, before the engine is. */
  early?: () => void,
  more: { at?: number } = {}
): Promise<TipController> {
  world.priceNow = priceNow
  cachedSession = session()
  detach = paymentsStore.attachShell()
  tokenNames(`${world.user}|session-${world.user}`)
  paymentsStore.setAuth('signed-in')
  paymentsActions.register('control', { target: line, meta })
  early?.()
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () => root!.render(h(PaymentsEngine)))
  await vi.waitFor(
    () => {
      const tip = paymentsStore.get().tips.control
      expect({ ready: tip?.ready, unavailable: tip?.unavailable }).toEqual({
        ready: true,
        unavailable: null,
      })
    },
    { timeout: 5000 }
  )
  const tip = paymentsStore.get().tips.control!
  if (early) return tip
  // What stands before the press, or comes with it.
  const given = first?.(tip)
  // The hand-off sends with the price of the press that started its run.
  await act(async () =>
    tip.tip({
      ...{ pressPriceUsd: PRESSED, ...pressNow({ waited: true }) },
      ...(given ? { first: given } : {}),
      ...more,
    })
  )
  return tip
}

const phaseOf = () => paymentsStore.get().tips.control?.state

/** The press whose gift ask it was. */
const PRESS = 'the-first-press'
/** The gift ask's request for this tip, prepared by the server now. */
const askedFor =
  (over: Partial<FirstTipRequest> = {}, prepare = true) =>
  (tip: TipController): FirstTipRequest => {
    const cents = over.amountCents ?? tip.amount!.cents
    return {
      requestId: 'first-tip-1',
      articleId: ARTICLE,
      amountCents: tip.amount!.cents,
      highlight: line.kind === 'passage' ? line.passage : null,
      madeAt: clocksNow(),
      press: { id: PRESS, names: [] },
      ...over,
      ...(prepare
        ? {
            prepared: {
              ...world.server.prepare({
                keyId: 1,
                amount: centsToBaseUnits(cents, world.priceNow),
                writer: world.writer,
                articleId: world.article,
              }),
              ...noOtherTips({ requestId: 'first-tip-1', pressId: PRESS }),
            } as never,
          }
        : {}),
    }
  }

describe('a handed first tip, through the engine and the real signer', () => {
  it('the price three times over since the press: refused before signing, nothing submitted or moved', async () => {
    await handFirstTip(PRESSED * 3)
    await vi.waitFor(() => expect(phaseOf()?.phase).toBe('failed'), {
      timeout: 5000,
    })
    const state = phaseOf() as { phase: 'failed'; code: string }
    expect({
      code: state.code,
      submitted: world.calls.submit,
    }).toMatchObject({
      code: expect.stringMatching(
        /^STOPPED_(price_out_of_bounds|below_limit)$/
      ),
      submitted: 0,
    })
  })

  it("the gift ask's prepare for this same tip: sent under its request id with no prepare of its own", async () => {
    await handFirstTip(PRESSED * 1.05, askedFor())
    await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
      timeout: 5000,
    })
    expect({
      prepared: world.calls.prepare,
      submitted: world.calls.submit,
      requestId: (phaseOf() as { requestId?: string }).requestId,
    }).toEqual({ prepared: 0, submitted: 1, requestId: 'first-tip-1' })
  })

  it("the gift ask's prepare, with the price three times over: refused before signing, as with its own prepare", async () => {
    await handFirstTip(PRESSED * 3, askedFor())
    await vi.waitFor(() => expect(phaseOf()?.phase).toBe('failed'), {
      timeout: 5000,
    })
    expect(world.calls).toEqual({ prepare: 0, submit: 0 })
  })

  it("a request for another amount: a new request id, and the bar's own prepare", async () => {
    await handFirstTip(PRESSED * 1.05, askedFor({ amountCents: 1 }, true))
    await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
      timeout: 5000,
    })
    expect(world.calls).toEqual({ prepare: 1, submit: 1 })
    expect((phaseOf() as { requestId?: string }).requestId).not.toBe(
      'first-tip-1'
    )
  })

  describe("the gift ask's prepare, made longer ago than it lasts", () => {
    /** The clocks of a request made that long ago. */
    const longAgo = () => ({
      steady: performance.now() - FIRST_TIP_FOR_MS - 1,
      wall: Date.now() - FIRST_TIP_FOR_MS - 1,
    })
    const askedLongAgo = (tip: TipController) => {
      const first = askedFor({ madeAt: longAgo() })(tip)
      world.made.set('first-tip-1', first.prepared!.prepareId)
      return first
    }

    it('is replaced on the server before anything is signed: one tip, under the new id', async () => {
      await handFirstTip(PRESSED * 1.05, askedLongAgo)
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
        timeout: 5000,
      })
      const sent = world.asked[1]?.[0]
      expect(sent).not.toBe('first-tip-1')
      expect(world.asked).toEqual([['first-tip-1'], [sent, 'first-tip-1']])
      // One signature, however often its voucher is sent.
      expect(new Set(world.vouchers).size).toBe(1)
      expect(JSON.parse(world.vouchers[0]!).prepareId).not.toBe(
        world.made.get('first-tip-1')
      )
    })

    it('has ended there: the same', async () => {
      await handFirstTip(PRESSED * 1.05, (tip) => {
        world.ended.add('first-tip-1')
        return askedFor({ madeAt: longAgo() }, false)(tip)
      })
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
        timeout: 5000,
      })
      expect(world.asked).toEqual([
        ['first-tip-1'],
        [expect.any(String), 'first-tip-1'],
      ])
      expect(world.asked[1]![0]).not.toBe('first-tip-1')
      expect(new Set(world.vouchers).size).toBe(1)
    })
  })

  describe('a first tip this browser asked for and stopped waiting for', () => {
    const pair = () => `${world.user}|session-${world.user}`
    /** The page left the ask's request; the server prepared it or not. */
    const left = (prepare: boolean) => (tip: TipController) => {
      const { prepared, press: _, ...request } = askedFor({}, prepare)(tip)
      if (prepared) world.made.set('first-tip-1', prepared.prepareId)
      leftTips.leave(pair(), { ...request, names: [PRESS], first: PRESS })
    }
    /** An ordinary press of the same tip, with no first tip handed over. */
    const press = async (prepare: boolean) => {
      await handFirstTip(PRESSED * 1.05, (tip) => {
        left(prepare)(tip)
        return undefined as never
      })
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
        timeout: 5000,
      })
    }

    it.each([
      ['the server prepared it, and the page never read the answer', true],
      ['the server never prepared it', false],
    ])(
      '%s: an ordinary press sends it once, under its request',
      async (_name, prepare) => {
        await press(prepare)
        expect({
          asked: world.asked,
          calls: world.calls,
          requestId: (phaseOf() as { requestId?: string }).requestId,
          left: leftTips.has(pair(), 'first-tip-1'),
        }).toEqual({
          asked: [['first-tip-1']],
          calls: { prepare: 1, submit: 1 },
          requestId: 'first-tip-1',
          left: false,
        })
        if (prepare)
          expect(JSON.parse(world.vouchers[0]!).prepareId).toBe(
            world.made.get('first-tip-1')
          )
      }
    )

    it('a press before the money layer is ready (a page just loaded again): the same', async () => {
      await handFirstTip(PRESSED * 1.05, undefined, () => {
        const before = world.server.prepare({
          keyId: 1,
          amount: centsToBaseUnits(100, world.priceNow),
          writer: world.writer,
          articleId: world.article,
        }) as { prepareId: string }
        world.made.set('first-tip-1', before.prepareId)
        leftTips.leave(pair(), {
          requestId: 'first-tip-1',
          articleId: ARTICLE,
          amountCents: 100,
          highlight: line.kind === 'passage' ? line.passage : null,
          madeAt: { steady: null, wall: Date.now() - 60_000 },
        })
        paymentsActions.queueTap('control', {
          pair: pair(),
          target: line,
          meta,
          requestId: 'the-press',
          cents: 100,
          ...{ at: Date.now(), steady: performance.now() },
        })
      })
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
        timeout: 5000,
      })
      expect(world.asked).toEqual([['first-tip-1']])
      expect(world.vouchers.map((v) => JSON.parse(v).prepareId)).toEqual([
        world.made.get('first-tip-1'),
      ])
      expect(leftTips.has(pair(), 'first-tip-1')).toBe(false)
    })

    it('its row on the server is no earlier tip on its way; any other open row is', async () => {
      const row = (requestId: string) => ({
        requestId,
        articleId: ARTICLE,
        state: 'pending',
      })
      stable.recent = {
        userId: world.user,
        outcomes: [row('first-tip-1'), row('an-older-tip')],
      }
      const listed = () => paymentsStore.get().pending[ARTICLE]
      // Refused before it is signed (the price moved), so nothing goes. The
      // page keeps its id for the next press.
      await handFirstTip(PRESSED * 3, askedFor({}, false))
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('failed'), {
        timeout: 5000,
      })
      expect(leftTips.has(pair(), 'first-tip-1')).toBe(true)
      expect(listed()).toEqual([['an-older-tip']])
      await act(async () => leftTips.take('first-tip-1'))
      expect(listed()).toContainEqual(['first-tip-1'])
    })

    it('the next tip of the same line is a new one', async () => {
      await press(true)
      await act(async () => paymentsStore.get().tips.control!.reset())
      await act(async () => paymentsStore.get().tips.control!.tip())
      const sent = () =>
        new Set(world.vouchers.map((v) => JSON.parse(v).prepareId)).size
      await vi.waitFor(() => expect(sent()).toBe(2), { timeout: 5000 })
      expect(world.asked).toEqual([['first-tip-1'], [expect.any(String)]])
      expect(world.asked[1]).not.toEqual(['first-tip-1'])
    })
  })

  describe("the gift ask's prepare refused as expired at the submit (a clock that missed the time)", () => {
    it('ends the press without signing another voucher', async () => {
      world.expiredSubmits = 1
      await handFirstTip(PRESSED * 1.05, askedFor())
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('failed'), {
        timeout: 5000,
      })
      expect(world.calls.prepare).toBe(0)
      expect(new Set(world.vouchers).size).toBe(1)
      expect(world.releases).toEqual([
        {
          requestId: 'first-tip-1',
          prepareId: JSON.parse(world.vouchers[0]!).prepareId,
          ...{ pressId: PRESS, leftPressId: [] },
        },
      ])
      expect(world.server.accepted.size).toBe(0)
    })

    it("a tip not under a gift ask's request, refused as expired: refused, with no second voucher", async () => {
      world.expiredSubmits = 1
      await handFirstTip(PRESSED * 1.05)
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('failed'), {
        timeout: 5000,
      })
      expect(world.calls.prepare).toBe(1)
      expect(new Set(world.vouchers).size).toBe(1)
      expect(world.releases).toEqual([
        {
          requestId: expect.any(String),
          prepareId: JSON.parse(world.vouchers[0]!).prepareId,
          ...{ pressId: expect.any(String), leftPressId: [] },
        },
      ])
    })
  })

  describe('the time of its press goes with it', () => {
    const pressedAgo = (ms: number) => ({ at: Date.now() - ms })
    const pair = () => `${world.user}|session-${world.user}`

    it('a press that turned four minutes old on the way to the signature: nothing signed, its request closed; the next press is one new tip', async () => {
      const tip = await handFirstTip(
        PRESSED,
        askedFor(),
        undefined,
        pressedAgo(FIRST_TIP_FOR_MS)
      )
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('failed'), {
        timeout: 5000,
      })
      expect(phaseOf()).toMatchObject({ code: 'TAB_PREPARE_EXPIRED' })
      expect(world.vouchers).toEqual([])
      const closed = world.releases[0]?.prepareId
      expect(world.releases).toEqual([
        {
          ...{ requestId: 'first-tip-1', prepareId: expect.any(String) },
          ...{ pressId: PRESS, leftPressId: [] },
        },
      ])
      await act(async () => tip.reset())
      await act(async () => paymentsStore.get().tips.control!.tip())
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
        timeout: 5000,
      })
      // Under the id that was offered first, then under a new one that names it.
      expect(world.asked).toEqual([
        ['first-tip-1'],
        [expect.any(String), 'first-tip-1'],
      ])
      const signed = world.vouchers.map((v) => JSON.parse(v).prepareId)
      expect(new Set(signed).size).toBe(1)
      expect(signed).not.toContain(closed)
    })

    it('a younger one is sent', async () => {
      await handFirstTip(
        PRESSED,
        askedFor(),
        undefined,
        pressedAgo(FIRST_TIP_FOR_MS - 30_000)
      )
      await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
        timeout: 5000,
      })
      expect(new Set(world.vouchers).size).toBe(1)
    })

    it.each([
      ['two seconds before the engine was there', 2_000, 'failed', 0],
      ['as it was there (control)', 0, 'sent', 1],
    ])(
      'a press kept for the engine, made %s, and a prepare that takes a second less than four minutes: counted from the press',
      async (_, ago, phase, signed) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
          const prepare = world.server.prepare.bind(world.server)
          world.server.prepare = ((args: never) => {
            vi.setSystemTime(Date.now() + FIRST_TIP_FOR_MS - 1_000)
            return prepare(args)
          }) as typeof prepare
          await handFirstTip(PRESSED, undefined, () =>
            paymentsActions.queueTap('control', {
              pair: pair(),
              target: line,
              meta,
              requestId: 'the-press',
              cents: 100,
              ...{ at: Date.now() - ago, steady: null },
            })
          )
          await vi.waitFor(() => expect(phaseOf()?.phase).toBe(phase), {
            timeout: 5000,
          })
          expect(new Set(world.vouchers).size).toBe(signed)
        } finally {
          vi.useRealTimers()
        }
      }
    )
  })

  it('the same tip with no prepare from the ask: its request id, and the bar prepares it', async () => {
    await handFirstTip(PRESSED * 1.05, askedFor({}, false))
    await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
      timeout: 5000,
    })
    expect(world.calls).toEqual({ prepare: 1, submit: 1 })
    expect((phaseOf() as { requestId?: string }).requestId).toBe('first-tip-1')
  })

  it('a small move inside the bounds: signed, submitted and accepted', async () => {
    await handFirstTip(PRESSED * 1.05)
    await vi.waitFor(() => expect(phaseOf()?.phase).toBe('sent'), {
      timeout: 5000,
    })
    expect(world.readers).toEqual([
      { userId: world.user, readerAddress: READER },
    ])
    expect({
      prepared: world.calls.prepare,
      submitted: world.calls.submit,
    }).toEqual({ prepared: 1, submitted: 1 })
  })
})
