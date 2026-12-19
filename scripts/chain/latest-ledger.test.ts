/**
 * The node's latest ledger number (convex/lib/chain/latestLedger.ts): from
 * the short health answer, or, when that names none, from the ledger read.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpc } from '@stellar/stellar-sdk'
import {
  LEDGER_LEFT_MS,
  latestLedger,
} from '../../convex/lib/chain/latestLedger'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const ledger = () => ({
  getLatestLedger: vi.fn(async () => ({ sequence: 41 }) as never),
})

describe("the node's latest ledger number", () => {
  it('a healthy node: the number its health answer names, with no ledger read', async () => {
    const node = ledger()
    const getHealth = async () =>
      ({ status: 'healthy', latestLedger: 42 }) as never
    expect(await latestLedger({ ...node, getHealth })).toBe(42)
    expect(node.getLatestLedger).not.toHaveBeenCalled()
  })

  it.each([
    ['not healthy', { status: 'unhealthy', latestLedger: 42 }],
    ['healthy, with no number', { status: 'healthy' }],
    ['healthy, its number as text', { status: 'healthy', latestLedger: '42' }],
    ['healthy, its number zero', { status: 'healthy', latestLedger: 0 }],
    ['healthy, its number not whole', { status: 'healthy', latestLedger: 4.2 }],
    ['nothing at all', undefined],
  ])('an answer that is %s: the ledger read, once', async (_case, answer) => {
    const node = ledger()
    const getHealth = async () => answer as never
    expect(await latestLedger({ ...node, getHealth })).toBe(41)
    expect(node.getLatestLedger).toHaveBeenCalledTimes(1)
  })

  it("the SDK's own client: a node that refuses its health (behind, or with no such method) is asked for the ledger", async () => {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      const { method } = JSON.parse(String(init.body))
      asked.push(method)
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          error: { code: -32603, message: 'latency is too high' },
        }),
        { headers: { 'content-type': 'application/json' } }
      )
    })
    const server = new rpc.Server('http://127.0.0.1:9', { allowHttp: true })
    await expect(latestLedger(server)).rejects.toMatchObject({ code: -32603 })
    expect(asked).toEqual(['getHealth', 'getLatestLedger'])
  })

  it.each([404, 405, 503])(
    "the SDK's own client: a gateway that answers the health read with HTTP %i: the ledger read gives the number",
    async (status) => {
      const asked: string[] = []
      vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
        const { method } = JSON.parse(String(init.body))
        asked.push(method)
        const json = { headers: { 'content-type': 'application/json' } }
        return method === 'getHealth'
          ? new Response('{}', { ...json, status })
          : new Response(
              JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: 41 } }),
              json
            )
      })
      const server = new rpc.Server('http://127.0.0.1:9', { allowHttp: true })
      // The ledger read's own answer comes through (here, its refusal).
      await expect(latestLedger(server)).rejects.toMatchObject({ code: 41 })
      expect(asked).toEqual(['getHealth', 'getLatestLedger'])
    }
  )

  it('a request out of its time fails, with no second request', async () => {
    const fetch = vi.fn(
      (_url: unknown, init: RequestInit) =>
        new Promise<Response>((_, fail) =>
          init.signal!.addEventListener('abort', () =>
            fail(init.signal!.reason)
          )
        )
    )
    vi.stubGlobal('fetch', fetch)
    const server = new rpc.Server('http://127.0.0.1:9', {
      allowHttp: true,
      timeout: 20,
    })
    await expect(latestLedger(server)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('a request with no answer fails at once, with no second request', async () => {
    const fetch = vi.fn(async () => Promise.reject(new TypeError('[test]')))
    vi.stubGlobal('fetch', fetch)
    const server = new rpc.Server('http://127.0.0.1:9', { allowHttp: true })
    await expect(latestLedger(server)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe("both requests keep to one request's time", () => {
  const LIMIT = 1_500
  /** A node that refuses its health after `refusedAt`, then answers the
   * ledger read `ledgerTakes` later (never, with null); each client's
   * requests end at that client's limit, as the SDK's do. */
  function node(refusedAt: number, ledgerTakes: number | null) {
    const limits: number[] = []
    const after = <T>(ms: number, answer: () => T) =>
      new Promise<T>((done, fail) =>
        setTimeout(() => {
          try {
            done(answer())
          } catch (error) {
            fail(error)
          }
        }, ms)
      )
    const within = (limitMs: number) => ({
      getHealth: () =>
        after(refusedAt, () => {
          throw { code: -32603, message: 'latency is too high' }
        }),
      getLatestLedger: () => {
        limits.push(limitMs)
        return Promise.race([
          after(ledgerTakes ?? 60_000, () => ({ sequence: 41 }) as never),
          after(limitMs, () => {
            throw new Error('[test] out of its time')
          }),
        ])
      },
    })
    return { limits, bound: { limitMs: LIMIT, within } }
  }
  /** What the read gives, and how long it took. */
  async function read(at: ReturnType<typeof node>) {
    vi.useFakeTimers()
    const started = Date.now()
    const end = latestLedger(at.bound.within(LIMIT) as never, {
      ...at.bound,
      within: at.bound.within as never,
    }).then(
      (ledger) => ({ ledger, ms: Date.now() - started }),
      (error: Error) => ({ error: error.message, ms: Date.now() - started })
    )
    await vi.advanceTimersByTimeAsync(10_000)
    return end
  }

  it('refused early: the ledger read gets the time that is left, and answers', async () => {
    const at = node(100, 300)
    expect(await read(at)).toEqual({ ledger: 41, ms: 400 })
    expect(at.limits).toEqual([LIMIT - 100])
  })

  it('refused late, then answered late: cut at the one limit', async () => {
    const at = node(1_000, null)
    expect(await read(at)).toEqual({
      error: '[test] out of its time',
      ms: LIMIT,
    })
    expect(at.limits).toEqual([LIMIT - 1_000])
  })

  it('refused with too little left: no second request, and it fails at once', async () => {
    const at = node(LIMIT - LEDGER_LEFT_MS + 1, 10)
    expect(await read(at)).toEqual({
      error: "The node's latest ledger was not read in time.",
      ms: LIMIT - LEDGER_LEFT_MS + 1,
    })
    expect(at.limits).toEqual([])
  })

  it('refused with just enough left: the second request goes out', async () => {
    const at = node(LIMIT - LEDGER_LEFT_MS, 10)
    expect(await read(at)).toEqual({
      ledger: 41,
      ms: LIMIT - LEDGER_LEFT_MS + 10,
    })
  })
})
