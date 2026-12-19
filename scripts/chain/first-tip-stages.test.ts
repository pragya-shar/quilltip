/**
 * The first tip's stage lines (convex/lib/firstTipStages.ts): a fixed code,
 * the stage and the time, nothing else. And the page's warm-up call, which
 * has no work left to do.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { STAGE_LOG_CODE, noteStage } from '../../convex/lib/firstTipStages'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'

const modules = import.meta.glob('../../convex/**/*.ts')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('first tip stage lines', () => {
  it('a line holds the code, the stage and the time only', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    noteStage('grant_read')
    const line = JSON.parse(String(log.mock.calls[0]![0]))
    expect(Object.keys(line).sort()).toEqual(['at', 'code', 'stage'])
    expect(line).toMatchObject({ code: STAGE_LOG_CODE, stage: 'grant_read' })
  })
})

describe('the warm-up', () => {
  it('answers a new mark each time, so a page never asks for a second pair', async () => {
    const t = convexTest(schema, modules)
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => t.action(api.practice.warm, {}))
    )
    for (const answer of answers)
      expect(answer).toEqual({
        process: expect.stringMatching(/^[0-9a-f]{8}$/),
      })
    expect(new Set(answers.map((a) => a.process)).size).toBe(4)
  })

  it('takes no arguments, asks the network nothing, logs nothing and writes nothing', async () => {
    const t = convexTest(schema, modules)
    const node = vi.fn()
    vi.stubGlobal('fetch', node)
    const said = (['log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level)
    )
    await t.action(api.practice.warm, {})
    await expect(
      t.action(api.practice.warm, { reader: 'x' } as never)
    ).rejects.toThrow()
    expect(node).not.toHaveBeenCalled()
    for (const level of said) expect(level).not.toHaveBeenCalled()
    const rows = await t.run(async (ctx) => {
      let n = 0
      for (const name of Object.keys(schema.tables))
        n += (await ctx.db.query(name as never).take(1)).length
      return n
    })
    expect(rows).toBe(0)
  })
})
