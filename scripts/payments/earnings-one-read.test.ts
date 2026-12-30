// @vitest-environment happy-dom
/**
 * What a screen with earnings asks the server for, counted at the socket.
 * The real PaymentsShell and engine over the real Convex client; only the socket is a
 * stand-in, which answers as the server's sync protocol does, and the
 * session's token is a fixed one. The earnings are one read. The list of tips is a read
 * of its own, made only for a screen that shows the list, and the figures
 * follow the server without it.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ConvexProviderWithAuth, ConvexReactClient } from 'convex/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetEngineMemory } from '../../components/payments/PaymentsEngine'
import { PaymentsShell } from '../../components/payments/PaymentsShell'
import { paymentsStore } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import { A, TEST_CONVEX_URL, tokenNames } from './sessionToken'
import { installWebLocks } from '../browser/webLocks'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
installWebLocks()

vi.mock('next/navigation', () => ({ usePathname: () => '/pocket' }))
vi.mock('@/lib/payments/live/signer', () => ({
  createSigner: (readerAddress: string) => ({
    scope: { tabContractId: 'CTAB', readerAddress },
    deviceState: async () => ({ state: 'ready', keyId: 1, view: 'ready' }),
    heldKeyIds: async () => [],
    send: () => new Promise(() => {}),
  }),
}))

type Args = { role?: string; paginationOpts?: { cursor: string | null } }
type Change =
  | { type: 'Add'; queryId: number; udfPath: string; args: [Args] }
  | { type: 'Remove'; queryId: number }
type Frame = {
  type: string
  baseVersion?: number
  newVersion?: number
  modifications?: Change[]
}

/** Earnings in cents, as `earnings.mine` answers. */
const earnings = (over: object = {}) => ({
  isWriter: true,
  pendingCents: 0,
  availableCents: 0,
  collectedCents: 0,
  totalCents: 0,
  onHoldCents: 0,
  notPaidCents: 0,
  pendingCount: 0,
  settledCount: 0,
  onHoldCount: 0,
  notPaidCount: 0,
  oldestPendingAt: null,
  baseUnits: {
    token: 'XLM',
    pendingAndOnHold: '0',
    available: '0',
    collected: '0',
  },
  ...over,
})
const [userId, sessionId] = A.split('|')
const session = {
  userId,
  sessionId,
  accountAddress: null,
  network: 'testnet',
  wallet: null,
  prices: [],
  ledger: null,
  settlement: { enabled: true, expectedWithinMs: 75_000 },
  status: 'none',
  tokens: [],
  availableCents: 0,
  pendingCents: 0,
  limits: null,
  devices: [],
  comparesTips: true,
  recentRequestIds: [],
  onChain: false,
}

/** The server's side: what each read is answered, and what is open now. */
const server = {
  earnings: earnings() as object,
  /** Every read that was started, in order, by name and arguments. */
  started: [] as { name: string; args: Args }[],
  open: new Map<number, { name: string; args: Args }>(),
  socket: null as Socket | null,
  answer(name: string, args: Args): unknown {
    if (name === 'earnings:mine') return this.earnings
    if (name === 'balance:session') return session
    if (name === 'balance:acceptedRequests') return []
    if (name === 'activity:mine')
      return {
        page: [],
        isDone: args.paginationOpts?.cursor !== null,
        continueCursor: args.paginationOpts?.cursor === null ? 'next' : 'end',
      }
    return undefined
  },
  /** The server's figures change: every open read of them hears it. */
  async changes(value: object) {
    this.earnings = value
    await act(async () =>
      this.socket!.tell(
        [...this.open].flatMap(([queryId, { name }]) =>
          name === 'earnings:mine' ? [{ queryId, value }] : []
        )
      )
    )
  },
  /** How many reads of the writer's list, or of the earnings, are open. */
  count: (which: 'list' | 'earnings') =>
    [...server.open.values()].filter(({ name, args }) =>
      which === 'earnings'
        ? name === 'earnings:mine'
        : name === 'activity:mine' && args.role === 'writer'
    ).length,
}

const ts = (n: number) => {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64LE(BigInt(n))
  return bytes.toString('base64')
}

/** One connection, answered as the server answers it: each change of the
 * identity or of the set of reads is one transition. */
class Socket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number; reason: string }) => void
  private at = { querySet: 0, identity: 0, ts: 0 }
  constructor() {
    server.socket = this
    setTimeout(() => {
      this.readyState = 1
      this.onopen?.()
    }, 0)
  }
  tell(
    updates: { queryId: number; value: unknown }[],
    to: Partial<{ querySet: number; identity: number }> = {}
  ) {
    const from = this.at
    this.at = { ...from, ...to, ts: from.ts + 1 }
    this.onmessage?.({
      data: JSON.stringify({
        type: 'Transition',
        startVersion: { ...from, ts: ts(from.ts) },
        endVersion: { ...this.at, ts: ts(this.at.ts) },
        modifications: updates.map(({ queryId, value }) => ({
          type: 'QueryUpdated',
          queryId,
          value,
          logLines: [],
          journal: null,
        })),
      }),
    })
  }
  send(data: string) {
    const frame = JSON.parse(data) as Frame
    if (frame.type === 'Authenticate')
      setTimeout(() => this.tell([], { identity: frame.baseVersion! + 1 }), 0)
    if (frame.type !== 'ModifyQuerySet') return
    const updates: { queryId: number; value: unknown }[] = []
    for (const change of frame.modifications!) {
      if (change.type === 'Remove') {
        server.open.delete(change.queryId)
        continue
      }
      const name = change.udfPath.replace('.js', '')
      const read = { name, args: change.args[0] }
      server.open.set(change.queryId, read)
      server.started.push(read)
      const value = server.answer(name, read.args)
      if (value !== undefined) updates.push({ queryId: change.queryId, value })
    }
    setTimeout(() => this.tell(updates, { querySet: frame.newVersion! }), 0)
  }
  close() {
    this.readyState = 3
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }), 0)
  }
}

/** A session token the client keeps: it reads the times in it. */
const token = () => {
  const now = Math.floor(Date.now() / 1000)
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none' })}.${part({ sub: A, iat: now, exp: now + 3600 })}.s`
}
const signedIn = {
  isLoading: false,
  isAuthenticated: true,
  fetchAccessToken: async () => token(),
}
let root: Root | null = null
let client: ConvexReactClient | null = null
const letGo: (() => void)[] = []

beforeEach(async () => {
  server.earnings = earnings()
  server.started = []
  server.open.clear()
  tokenNames(A)
  client = new ConvexReactClient(TEST_CONVEX_URL, {
    webSocketConstructor: Socket as unknown as typeof WebSocket,
    unsavedChangesWarning: false,
  })
  root = createRoot(document.createElement('div'))
  await act(async () =>
    root!.render(
      h(
        ConvexProviderWithAuth,
        { client: client!, useAuth: () => signedIn },
        h(PaymentsShell)
      )
    )
  )
  await until(() => {
    expect(paymentsStore.get().engine).toBe('ready')
    expect(server.started.map((r) => r.name)).toContain('balance:session')
  })
})
afterEach(async () => {
  for (const stop of letGo.splice(0)) await act(async () => stop())
  await act(async () => root?.unmount())
  await client?.close()
  forgetEngineMemory()
  window.localStorage.clear()
})

/** Passes in short steps until the check holds: React draws what came in
 * only as each step ends. */
async function until(check: () => void) {
  const end = Date.now() + 5_000
  for (;;) {
    await act(async () => new Promise((done) => setTimeout(done, 10)))
    try {
      return check()
    } catch (error) {
      if (Date.now() > end) throw error
    }
  }
}
/** A screen that shows the earnings, or the writer's list, comes up. */
const shows = (what: 'earnings' | 'writer') =>
  act(async () => void letGo.push(paymentsActions.watch(what)))
const figures = () => {
  const view = paymentsStore.get().earnings
  return {
    status: view?.status,
    pending: view?.pending?.cents,
    available: view?.available?.cents,
    collected: view?.collected?.cents,
  }
}

describe('what a screen with earnings asks for', () => {
  it('neither list nor earnings while no screen shows them', () => {
    expect([server.count('earnings'), server.count('list')]).toEqual([0, 0])
  })

  it('earnings alone: one read of the earnings, none of the list', async () => {
    await shows('earnings')
    await until(() => expect(figures().status).toBe('ready'))
    expect([server.count('earnings'), server.count('list')]).toEqual([1, 0])
    expect(server.started.map((r) => r.name)).not.toContain(
      'activity:mineDirect'
    )
  })

  it('list and earnings together: one read of each', async () => {
    await shows('writer')
    await shows('earnings')
    await until(() => {
      expect(figures().status).toBe('ready')
      expect(paymentsStore.get().writerActivity?.status).toBe('ready')
    })
    expect([server.count('earnings'), server.count('list')]).toEqual([1, 1])
  })

  it('more of the list is one more page for the list, and nothing for the earnings', async () => {
    await shows('writer')
    await shows('earnings')
    await until(() =>
      expect(paymentsStore.get().writerActivity?.canLoadMore).toBe(true)
    )
    const before = server.started.length
    await act(async () => paymentsStore.get().writerActivity!.loadMore())
    await until(() =>
      expect(paymentsStore.get().writerActivity?.canLoadMore).toBe(false)
    )
    expect(
      server.started
        .slice(before)
        .map(({ name, args }) => [name, args.role, args.paginationOpts?.cursor])
    ).toEqual([['activity:mine', 'writer', 'next']])
  })

  it('a screen that goes takes its read with it', async () => {
    await shows('earnings')
    await until(() => expect(server.count('earnings')).toBe(1))
    await act(async () => letGo.pop()!())
    // A read is kept for a moment, so a sheet opened again asks nothing.
    await until(() => expect(server.count('earnings')).toBe(0))
    expect(server.count('list')).toBe(0)
  })
})

describe('the figures without the list', () => {
  it('follow a tip that arrives, its settlement and a withdrawal by themselves', async () => {
    await shows('earnings')
    await until(() =>
      expect(figures()).toEqual({
        status: 'ready',
        pending: 0,
        available: 0,
        collected: 0,
      })
    )
    const reads = server.started.length
    await server.changes(
      earnings({
        pendingCents: 97.5,
        totalCents: 97.5,
        pendingCount: 1,
        oldestPendingAt: Date.now(),
      })
    )
    expect(figures()).toMatchObject({ pending: 97.5, available: 0 })
    await server.changes(
      earnings({ availableCents: 97.5, totalCents: 97.5, settledCount: 1 })
    )
    expect(figures()).toMatchObject({ pending: 0, available: 97.5 })
    await server.changes(
      earnings({ collectedCents: 97.5, totalCents: 97.5, settledCount: 1 })
    )
    expect(figures()).toMatchObject({ available: 0, collected: 97.5 })
    // Nothing was asked again for any of it.
    expect(server.started).toHaveLength(reads)
    expect(server.count('list')).toBe(0)
  })

  it('say a tip is late from the server’s own time of the oldest one', async () => {
    await shows('earnings')
    await until(() => expect(figures().status).toBe('ready'))
    expect(paymentsStore.get().earnings?.lagging).toBe(false)
    await server.changes(
      earnings({
        pendingCents: 97.5,
        totalCents: 97.5,
        pendingCount: 1,
        oldestPendingAt: Date.now() - 24 * 60 * 60 * 1000,
      })
    )
    expect(paymentsStore.get().earnings?.lagging).toBe(true)
    expect(server.count('list')).toBe(0)
  })
})
