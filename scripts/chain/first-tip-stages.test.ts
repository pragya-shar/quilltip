/**
 * The first tip's stage lines (convex/lib/firstTipStages.ts): a fixed code,
 * the stage and the time, nothing else.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { STAGE_LOG_CODE, noteStage } from '../../convex/lib/firstTipStages'
import {
  freshProcess,
  processMark,
  takeFirstWork,
} from '../../convex/lib/nodeProcess'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'

/** The cached price's query: how often it was asked, and whether it fails. */
const price = vi.hoisted(() => ({ asked: 0, fails: false }))
vi.mock('../../convex/xlmPrice', async (original) => {
  const m = await original<typeof import('../../convex/xlmPrice')>()
  const query = m.getCachedXlmPrice as unknown as {
    _handler: (...a: unknown[]) => unknown
  }
  const handler = query._handler
  query._handler = (...a) => {
    price.asked += 1
    if (price.fails) throw new Error('[test] no store')
    return handler(...a)
  }
  return m
})

const modules = import.meta.glob('../../convex/**/*.ts')

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  Object.assign(price, { asked: 0, fails: false })
  const scope = globalThis as {
    __firstTipCalls?: number
    __firstTipProcess?: string
    __firstTipWorked?: boolean
  }
  delete scope.__firstTipCalls
  delete scope.__firstTipProcess
  delete scope.__firstTipWorked
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function lines(run: () => void): unknown[] {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    run()
    return log.mock.calls.map((c) => JSON.parse(String(c[0])))
  } finally {
    log.mockRestore()
  }
}

describe('first tip stage lines', () => {
  it('a line holds the code, the stage and the time only', () => {
    const [line] = lines(() => noteStage('grant_read'))
    expect(Object.keys(line as object).sort()).toEqual(['at', 'code', 'stage'])
    expect(line).toMatchObject({ code: STAGE_LOG_CODE, stage: 'grant_read' })
  })

  it('with `fresh`, the line holds that boolean too, and nothing else', () => {
    const [line] = lines(() => noteStage('grant_entered', true))
    expect(Object.keys(line as object).sort()).toEqual([
      'at',
      'code',
      'fresh',
      'stage',
    ])
    expect(line).toMatchObject({ stage: 'grant_entered', fresh: true })
  })
})

describe("a call is its process's first", () => {
  const uptime = (s: number) =>
    vi.stubGlobal('process', { ...process, uptime: () => s })

  it('the first call of a new process: fresh; every later one: not', () => {
    uptime(1.2)
    expect(freshProcess()).toBe(true)
    expect(freshProcess()).toBe(false)
    expect(freshProcess()).toBe(false)
    vi.unstubAllGlobals()
  })

  it('a process another action started over ten seconds ago: not fresh', () => {
    uptime(42)
    expect(freshProcess()).toBe(false)
    vi.unstubAllGlobals()
  })

  it('with no process clock: not fresh', () => {
    vi.stubGlobal('process', { ...process, uptime: undefined })
    expect(freshProcess()).toBe(false)
    vi.unstubAllGlobals()
  })
})

describe('the warm-up', () => {
  it('after the first in its process: takes no arguments, reads and writes nothing, logs nothing and answers its process after its hold', async () => {
    const t = convexTest(schema, modules)
    takeFirstWork()
    const node = vi.fn()
    vi.stubGlobal('fetch', node)
    const log = vi.spyOn(console, 'log')
    const warn = vi.spyOn(console, 'warn')
    // The first call also loads the modules, which takes time of its own:
    // the hold is timed on a second call.
    const first = await t.action(api.practice.warm, {})
    expect(first).toEqual({ process: expect.stringMatching(/^[0-9a-f]{8}$/) })
    delete (globalThis as { __firstTipCalls?: number }).__firstTipCalls
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const start = Date.now()
    // The same process: the same mark.
    expect(await t.action(api.practice.warm, {})).toEqual(first)
    expect(Date.now() - start).toBeGreaterThanOrEqual(38)
    // Short: the gift ask and the deploy wait for the same places.
    expect(timers.mock.calls.map(([, ms]) => ms ?? 0)).toContain(40)
    expect(
      Math.max(...timers.mock.calls.map(([, ms]) => ms ?? 0))
    ).toBeLessThanOrEqual(50)
    timers.mockRestore()
    expect(node).not.toHaveBeenCalled()
    expect(price.asked).toBe(0)
    expect(log).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    await expect(
      t.action(api.practice.warm, { reader: 'x' } as never)
    ).rejects.toThrow()
    // Nothing written anywhere.
    const tables = Object.keys(schema.tables)
    const rows = await t.run(async (ctx) => {
      let n = 0
      for (const name of tables)
        n += (await ctx.db.query(name as never).take(1)).length
      return n
    })
    expect(rows).toBe(0)
    // It counts as its process's call: a gift ask after it is not fresh.
    expect((globalThis as { __firstTipCalls?: number }).__firstTipCalls).toBe(1)
    // Another process: another mark.
    delete (globalThis as { __firstTipProcess?: string }).__firstTipProcess
    expect(processMark()).not.toBe(first.process)
  })

  describe('the first in its process', () => {
    /** The node's answers, and each request it was asked. */
    const asked: { method: string; signal: AbortSignal | null }[] = []
    const node = (
      answer: (signal: AbortSignal | null) => Promise<Response>
    ) => {
      asked.length = 0
      vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
      vi.stubEnv('STELLAR_RPC_URL', 'http://127.0.0.1:9')
      vi.stubGlobal('fetch', (_url: unknown, init: RequestInit) => {
        const signal = init.signal ?? null
        asked.push({ method: JSON.parse(String(init.body)).method, signal })
        return answer(signal)
      })
    }
    const healthy = async () =>
      new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { status: 'healthy', latestLedger: 5 },
        }),
        { headers: { 'content-type': 'application/json' } }
      )
    /** A node that answers nothing until the request is aborted. */
    const silent = (signal: AbortSignal | null) =>
      new Promise<Response>((_, reject) =>
        signal?.addEventListener('abort', () => reject(signal.reason))
      )
    /** The calls' answers, how long they took, and the lines they wrote. */
    const warm = async (calls: number) => {
      const t = convexTest(schema, modules)
      // The modules are loaded first: the time is the calls' own.
      takeFirstWork()
      await t.action(api.practice.warm, {})
      delete (globalThis as { __firstTipWorked?: boolean }).__firstTipWorked
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const start = Date.now()
      const answers = await Promise.all(
        Array.from({ length: calls }, () => t.action(api.practice.warm, {}))
      )
      const ms = Date.now() - start
      const said = log.mock.calls.map((c) => JSON.parse(String(c[0])))
      log.mockRestore()
      return { answers, ms, said, t }
    }
    const OK = { process: expect.any(String) }

    it('two calls at once: one query and one read of the node between them, one line with a boolean and a time, nothing written', async () => {
      node(healthy)
      const { answers, said, t } = await warm(2)
      expect(answers).toEqual([OK, OK])
      expect(asked.map((a) => a.method)).toEqual(['getHealth'])
      expect(price.asked).toBe(1)
      expect(said).toEqual([
        {
          code: STAGE_LOG_CODE,
          stage: 'warm_first_work',
          at: expect.any(Number),
          ok: true,
          ms: expect.any(Number),
        },
      ])
      const rows = await t.run(async (ctx) => {
        let n = 0
        for (const name of Object.keys(schema.tables))
          n += (await ctx.db.query(name as never).take(1)).length
        return n
      })
      expect(rows).toBe(0)
    })

    it('a query that fails: the call answers as usual, its line says so, and it is not tried again', async () => {
      node(healthy)
      price.fails = true
      const { answers, said, t } = await warm(1)
      expect(answers).toEqual([OK])
      expect(said).toMatchObject([{ stage: 'warm_first_work', ok: false }])
      expect(await t.action(api.practice.warm, {})).toEqual(OK)
      expect(price.asked).toBe(1)
    })

    it('a node that never answers: its request is aborted, the call answers within a second, and the next call asks nothing', async () => {
      node(silent)
      const { answers, ms, said, t } = await warm(1)
      expect(answers).toEqual([OK])
      expect(asked[0]?.signal?.aborted).toBe(true)
      expect(ms).toBeGreaterThanOrEqual(850)
      expect(ms).toBeLessThan(1000)
      expect(said).toMatchObject([{ stage: 'warm_first_work', ok: false }])
      expect(await t.action(api.practice.warm, {})).toEqual(OK)
      expect(asked).toHaveLength(1)
    })

    it('a node that ignores the abort: the call still answers within a second', async () => {
      node(() => new Promise(() => {}))
      const { answers, ms, said } = await warm(1)
      expect(answers).toEqual([OK])
      expect(ms).toBeLessThan(1000)
      expect(said).toMatchObject([{ ok: false }])
    })

    it.each([
      ['a node that refuses', async () => Promise.reject(new Error('[test]'))],
      ['an answer that is no JSON', async () => new Response('<html>')],
    ])(
      '%s: the call answers as usual, and it is not tried again',
      async (_case, answer) => {
        node(answer)
        const { answers, said, t } = await warm(1)
        expect(answers).toEqual([OK])
        expect(said).toHaveLength(1)
        await t.action(api.practice.warm, {})
        expect(asked).toHaveLength(1)
      }
    )

    it('a network that is not testnet: the node is not asked, and the call answers as usual', async () => {
      node(healthy)
      vi.stubEnv('STELLAR_NETWORK', 'PUBLIC')
      const { answers, said } = await warm(1)
      expect(answers).toEqual([OK])
      expect(asked).toEqual([])
      expect(said).toMatchObject([{ ok: false }])
    })
  })
})
