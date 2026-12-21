import { describe, expect, it } from 'vitest'

import { COLLECT } from '../../lib/copy/tab'

/**
 * The two notes under a writer's collect totals. The server counts each
 * reader key that tipped this writer, so one reader with two keys counts
 * twice: neither note may state a number of readers. A tip that closed
 * unpaid may be paid in part, and that part is in the totals: the note
 * speaks only of the part that is not paid, and promises no settlement.
 */
describe("a writer's collect notes", () => {
  it('the unpaid note names the unpaid part, and no reader count', () => {
    expect(COLLECT.unpaid).toBe(
      'Some tips were paid only in part, or not paid, when a reader’s tab closed or its key ran out. The unpaid part will not arrive.'
    )
    // No count can be given to it.
    expect(typeof COLLECT.unpaid).toBe('string')
    expect(COLLECT.unpaid).not.toMatch(/\d|readers|will not be paid/)
  })

  it('the shortfall note gives the amount, no reader count and no promise', () => {
    expect(COLLECT.shortfall('0.4875 XLM')).toBe(
      '0.4875 XLM of what is waiting is from tabs that ran short. Each of those tips can settle only after its reader adds funds.'
    )
    // The amount is its only argument: no count can be given to it.
    expect(COLLECT.shortfall.length).toBe(1)
    const words = COLLECT.shortfall('X')
    expect(words).not.toMatch(/\d|readers|It settles after/)
  })
})
