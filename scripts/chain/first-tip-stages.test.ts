/**
 * The first tip's stage lines (convex/lib/firstTipStages.ts): a fixed code,
 * the stage and the time, nothing else; a query writes its line only for an
 * account made in the last two minutes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NEW_ACCOUNT_STAGE_MS,
  STAGE_LOG_CODE,
  noteQueryStage,
  noteStage,
} from '../../convex/lib/firstTipStages'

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

  it('a query writes its line for an account made in the last two minutes', () => {
    const now = Date.now()
    expect(lines(() => noteQueryStage('passkey_query', now - 1_000))).toEqual([
      expect.objectContaining({ stage: 'passkey_query' }),
    ])
    expect(
      lines(() =>
        noteQueryStage('session_query', now - NEW_ACCOUNT_STAGE_MS + 5_000)
      )
    ).toHaveLength(1)
  })

  it('an older account: no line, so ordinary page views write none', () => {
    const now = Date.now()
    expect(
      lines(() => noteQueryStage('session_query', now - NEW_ACCOUNT_STAGE_MS))
    ).toEqual([])
    expect(
      lines(() => noteQueryStage('passkey_query', now - 86_400_000))
    ).toEqual([])
  })
})
