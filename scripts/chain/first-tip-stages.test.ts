/**
 * The first tip's stage lines (convex/lib/firstTipStages.ts): a fixed code,
 * the stage and the time, nothing else.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { STAGE_LOG_CODE, noteStage } from '../../convex/lib/firstTipStages'
import { freshProcess, processMark } from '../../convex/lib/nodeProcess'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'

const modules = import.meta.glob('../../convex/**/*.ts')

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  const scope = globalThis as {
    __firstTipCalls?: number
    __firstTipProcess?: string
  }
  delete scope.__firstTipCalls
  delete scope.__firstTipProcess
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
  it('takes no arguments, writes nothing, logs nothing and answers its process after its hold', async () => {
    const t = convexTest(schema, modules)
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
})
