// @vitest-environment happy-dom
/**
 * The number of a press over the real Convex client: the page's engine
 * (components/payments/PaymentsEngine) reads its balance and its number as two
 * queries of one socket, which a stand-in server answers together, apart, late
 * or with an error. A number never counts beside an older balance: that one
 * would not list the tip the number counts, and a second press would be a
 * second tip. And no press waits for the number.
 */
import { createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexProvider, ConvexReactClient } from 'convex/react'
import { convexToJson, type Value } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '@/convex/_generated/dataModel'
import {
  PaymentsEngine,
  forgetEngineMemory,
} from '@/components/payments/PaymentsEngine'
import { leftTips } from '@/lib/payments/leftTips'
import type { OutboxEntry } from '@/lib/payments/outbox'
import { paymentsStore } from '@/lib/payments/store'
import { paymentsActions } from '@/lib/payments/storeActions'
import { sendBalanceTip } from '@/lib/payments/tip'
import { tipNumber } from '@/lib/payments/tipNumber'
import { tipOffers } from '@/lib/payments/tipOffers'
import type { TipTarget } from '@/lib/payments/types'
import { installWebLocks } from '../browser/webLocks'
import { freshWebLocks } from './freshLocks'
import { pressNow } from './pressNow'
import { A, TEST_CONVEX_URL, jwt, tokenNames } from './sessionToken'

installWebLocks()

// The page is signed in, and the client has confirmed it.
vi.mock('convex/react', async (actual) => ({
  ...(await actual<typeof import('convex/react')>()),
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
}))
vi.mock('@convex-dev/auth/react', async (actual) => ({
  ...(await actual<object>()),
  useAuthToken: () => jwt(A),
}))
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    retireAfterBind: async () => [],
    send: (entry: OutboxEntry, keyId: number, deps: object) =>
      sendBalanceTip(entry, keyId, {
        ...(deps as Parameters<typeof sendBalanceTip>[2]),
        sign: async () => ({ kind: 'stop', reason: 'above_limit' }) as never,
        commit: async () => {},
      }),
  }),
}))

const BALANCE = 'balance:session'
const NUMBER = 'balance:tipRevision'
const G = 'a'.repeat(16)
const at = (n: number) => `${G}:${n}`
const session = (recentRequestIds: string[] = []) => ({
  ...{ userId: 'user-a', sessionId: 'session-1', status: 'open' },
  ...{ accountAddress: 'GREADER', network: 'testnet', onChain: true },
  wallet: { address: 'GREADER', verifiedAt: 1 },
  prices: [{ token: 'xlm', usd: 0.127328, at: Date.now() }],
  ledger: { sequence: 100, closedAt: Date.now() },
  settlement: { enabled: true, expectedWithinMs: 75_000 },
  tokens: [
    {
      ...{ token: 'xlm', contractId: 'C', confirmed: '9000000000' },
      ...{ outstanding: '0', available: '9000000000', availableCents: 0 },
    },
  ],
  ...{ availableCents: 0, pendingCents: 0 },
  limits: {
    ...{ perTipCents: 500, dailyCents: 50_000, acceptedTodayCents: 0 },
    acceptedDay: new Date().toISOString().slice(0, 10),
    ...{ minTipCents: 10, quickTipMaxCents: 500, defaultTipCents: 100 },
  },
  devices: [
    { keyId: 1, publicKey: 'P', validUntilLedger: 1_000_000, revoked: false },
  ],
  ...{ comparesTips: true, recentRequestIds },
})
const number = (n: number) => ({
  ...{ userId: 'user-a', sessionId: 'session-1', revision: at(n) },
})

/** The server's side of the socket: Convex's sync protocol, as far as this
 * page speaks it. What is not in `answers` has no answer yet. */
type Told = { type: string; [key: string]: unknown }
const server = {
  answers: new Map<string, unknown>(),
  reads: new Map<number, string>(),
  mutations: [] as { path: string; args: Record<string, unknown> }[],
  /** Answers a prepare. */
  prepare: null as null | ((args: Record<string, unknown>) => object),
  /** How many reads each message of the page asked for. */
  asked: [] as string[][],
  tell: (() => {}) as (message: Told) => void,
  querySet: 0,
  ts: 0,
}
const stamp = (n: number) => {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64LE(BigInt(n))
  return bytes.toString('base64')
}
/** One Transition: these answers, all of one moment. */
function says(answers: Record<string, unknown>, querySet = server.querySet) {
  for (const [path, answer] of Object.entries(answers))
    server.answers.set(path, answer)
  const start = { querySet: server.querySet, identity: 0, ts: stamp(server.ts) }
  server.querySet = querySet
  server.ts += 1
  server.tell({
    type: 'Transition',
    startVersion: start,
    endVersion: { ...start, querySet, ts: stamp(server.ts) },
    modifications: [...server.reads]
      .filter(([, path]) => path in answers)
      .map(([queryId, path]) => ({
        ...{ queryId, logLines: [], journal: null },
        ...(answers[path] instanceof Error
          ? { type: 'QueryFailed', errorMessage: answers[path].message }
          : {
              type: 'QueryUpdated',
              value: convexToJson(answers[path] as Value),
            }),
      })),
  })
}
class ServerSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number; reason: string }) => void
  constructor() {
    server.tell = (message) =>
      this.onmessage?.({ data: JSON.stringify(message) })
    setTimeout(() => {
      this.readyState = 1
      this.onopen?.()
    }, 0)
  }
  send(data: string) {
    const message = JSON.parse(data)
    if (message.type === 'ModifyQuerySet') {
      const added: Record<string, unknown> = {}
      const paths: string[] = []
      for (const change of message.modifications) {
        if (change.type === 'Remove') {
          server.reads.delete(change.queryId)
          continue
        }
        const path = change.udfPath.replace(/\.js(?=:)/, '')
        server.reads.set(change.queryId, path)
        paths.push(path)
        if (server.answers.has(path)) added[path] = server.answers.get(path)
      }
      if (paths.length) server.asked.push(paths)
      setTimeout(() => says(added, message.newVersion), 0)
    }
    if (message.type === 'Mutation') {
      const path = message.udfPath.replace(/\.js(?=:)/, '')
      const args = message.args[0]
      server.mutations.push({ path, args })
      const reply = { requestId: message.requestId, logLines: [] }
      setTimeout(() => {
        const refused =
          path === 'tabs:prepareTip' ? server.prepare?.(args) : undefined
        if (refused)
          return server.tell({
            ...{ type: 'MutationResponse', success: false, ...reply },
            ...{ result: 'refused', errorData: refused },
          })
      }, 0)
    }
  }
  close() {
    this.readyState = 3
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0)
  }
  addEventListener() {}
  removeEventListener() {}
}

const ARTICLE = 'jh7777s11fpgcd26ntb8fzy45s8k1jkb' as Id<'articles'>
const WHOLE: TipTarget = { kind: 'article', articleId: ARTICLE }
const meta = { articleTitle: 'An article', writerName: 'A writer', href: null }
let root: Root
let detach: () => void
let client: ConvexReactClient
/** What a press could take at each change of the page: the number, and
 * whether the tip that is offered again was taken off its button by then. */
let moments: { number: string | null; offered: string[] }[]
const control = () => paymentsStore.get().tips.whole!
const known = () => tipNumber.at(A, Infinity)
const until = (test: () => void) => vi.waitFor(test, { timeout: 4_000 })
const prepares = () =>
  server.mutations
    .filter(({ path }) => path === 'tabs:prepareTip')
    .map(({ args }) => args)
async function press() {
  await new Promise((resolve) => setTimeout(resolve, 2))
  const steady = performance.now()
  void control().tip(
    pressNow({ steady, seenRevision: tipNumber.at(A, steady) })
  )
}

beforeEach(async () => {
  Object.assign(server, { querySet: 0, ts: 0, prepare: null })
  server.answers = new Map<string, unknown>([
    [
      'balance:tipContext',
      { tippable: true, reason: null, ownArticle: false } as unknown,
    ],
    ['balance:acceptedRequests', []],
  ])
  server.reads.clear()
  server.mutations = []
  server.asked = []
  moments = []
  detach = paymentsStore.attachShell()
  tokenNames(A)
  paymentsStore.setAuth('signed-in')
  paymentsActions.register('whole', { target: WHOLE, meta })
  client = new ConvexReactClient(TEST_CONVEX_URL, {
    webSocketConstructor: ServerSocket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
})
afterEach(async () => {
  root.unmount()
  await client.close()
  forgetEngineMemory()
  leftTips.clear()
  freshWebLocks()
  paymentsActions.unregister('whole')
  paymentsStore.setAuth('loading')
  window.localStorage.clear()
  paymentsStore.setSession(null)
  detach()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})
async function opens() {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  root.render(h(ConvexProvider, { client }, h(PaymentsEngine)))
  await until(() =>
    expect(server.asked.flat()).toEqual(
      expect.arrayContaining([BALANCE, NUMBER])
    )
  )
}
const watched = () => {
  const took = tipNumber.took
  vi.spyOn(tipNumber, 'took').mockImplementation((...given) => {
    took(...given)
    moments.push({ number: known(), offered: tipOffers.ids(A) })
  })
}

describe('a page that opens', () => {
  it('asks for its balance and its number in one message, and has both at the first answer', async () => {
    server.answers.set(BALANCE, session())
    server.answers.set(NUMBER, number(1))
    await opens()
    expect(
      server.asked.filter((paths) =>
        paths.some((path) => path === BALANCE || path === NUMBER)
      )
    ).toEqual([expect.arrayContaining([BALANCE, NUMBER])])
    await until(() => expect(control().ready).toBe(true))
    // The press that finds the button ready has the number with it.
    expect(known()).toBe(at(1))
    server.prepare = () => ({ code: 'TAB_NOT_READY', message: '' })
    await press()
    await until(() => expect(prepares()).toHaveLength(1))
    expect(prepares()).toMatchObject([
      { seenRevision: at(1), requestId: expect.stringContaining(`${G}-`) },
    ])
  })

  it('has no number while only that one was answered: it may count a tip that no balance lists yet', async () => {
    await opens()
    says({ [NUMBER]: number(2) })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(known()).toBeNull()
    says({ [BALANCE]: session() })
    await until(() => expect(known()).toBe(at(2)))
  })

  it.each([
    ['has not come', undefined],
    ['fails', new Error('Could not find public function')],
  ])(
    'and whose number %s: a press goes out at once, with none',
    async (_, answer) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      server.answers.set(BALANCE, session())
      if (answer) server.answers.set(NUMBER, answer)
      server.prepare = () => ({ code: 'TAB_NOT_READY', message: '' })
      await opens()
      await until(() => expect(control().ready).toBe(true))
      const pressed = performance.now()
      await press()
      await until(() => expect(prepares()).toHaveLength(1))
      expect(performance.now() - pressed).toBeLessThan(500)
      const [asked] = prepares()
      expect(asked).toMatchObject({ seenRevision: null })
      expect(asked!.requestId).toBe(`none-${asked!.pressId}`)
      // Late, or once it is asked again: the next press has it.
      says({ [NUMBER]: number(3) })
      if (!answer) await until(() => expect(known()).toBe(at(3)))
    }
  )
})

describe('a tip accepted elsewhere', () => {
  it('its number counts only once the balance of the same answer has taken it off the button that offers it', async () => {
    server.answers.set(BALANCE, session())
    server.answers.set(NUMBER, number(1))
    server.prepare = () => ({ code: 'TAB_NOT_READY', message: '' })
    await opens()
    await until(() => expect(control().ready).toBe(true))
    await press()
    await until(() => expect(control().state.phase).toBe('failed'))
    const id = prepares()[0]!.requestId as string
    expect(tipOffers.ids(A)).toEqual([id])
    watched()
    says({ [BALANCE]: session([id]), [NUMBER]: number(4) })
    await until(() => expect(known()).toBe(at(4)))
    // No press could have gone out with the new number and the old offer.
    expect(moments.filter(({ number: seen }) => seen === at(4))).not.toEqual([])
    for (const moment of moments)
      if (moment.number === at(4)) expect(moment.offered).toEqual([])
    await until(() => expect(control().state.phase).toBe('sent'))
    expect(prepares()).toHaveLength(1)
  })
})
