/**
 * The first tip's stage lines (convex/lib/firstTipStages.ts): a fixed code,
 * the stage and the time, nothing else.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { STAGE_LOG_CODE, noteStage } from '../../convex/lib/firstTipStages'

afterEach(() => {
  vi.restoreAllMocks()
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
})
