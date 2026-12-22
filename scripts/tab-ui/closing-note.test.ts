import { describe, expect, it } from 'vitest'

import { TAB_BALANCE, TAB_CLOSE } from '../../lib/copy/tab'

/**
 * The note under a closing tab's balance answers when it unlocks and what
 * the reader does then, beside the figure (#671).
 */
describe('closing tab balance note', () => {
  it('names the unlock date and the Withdraw action', () => {
    expect(TAB_BALANCE.closingFreeNote('Monday 30 November', false)).toBe(
      'Unlocks around Monday 30 November. Come back then and choose Withdraw to get back the money you added. Quick tips are off while your tab closes.'
    )
  })

  it('without a date, states the waiting period', () => {
    expect(TAB_BALANCE.closingFreeNote(null, false)).toBe(
      'Unlocks after about 3 days. Come back then and choose Withdraw to get back the money you added. Quick tips are off while your tab closes.'
    )
  })

  it('once unlocked, says so and names the action', () => {
    const note = TAB_BALANCE.closingFreeNote('Monday 30 November', true)
    expect(note).toBe(
      'Unlocked. Choose Withdraw to get back the money you added.'
    )
    expect(note).not.toContain('Come back')
  })

  it('after the estimate, says "soon" and never a past date (#671)', () => {
    const note = TAB_BALANCE.closingFreeNote('Monday 30 November', false, true)
    expect(note).toBe(
      'Unlocks soon. Check back and choose Withdraw to get back the money you added. Quick tips are off while your tab closes.'
    )
    expect(note).not.toContain('Monday 30 November')
    expect(note).not.toContain('Come back then')
    expect(TAB_CLOSE.unlocksSoon).toBe('Unlocks soon')
    // Ready wins over overdue.
    expect(TAB_BALANCE.closingFreeNote(null, true, true)).toBe(
      'Unlocked. Choose Withdraw to get back the money you added.'
    )
  })

  it('with no known money of the reader’s own, names no Withdraw', () => {
    expect(
      TAB_BALANCE.closingFreeNote('Monday 30 November', false, false, false)
    ).toBe(
      'Unlocks around Monday 30 November. Quick tips are off while your tab closes.'
    )
    expect(TAB_BALANCE.closingFreeNote(null, false, true, false)).toBe(
      'Unlocks soon. Quick tips are off while your tab closes.'
    )
    expect(TAB_BALANCE.closingFreeNote(null, true, false, false)).toBe(
      'Unlocked.'
    )
  })

  it('uses the same date wording as the close timeline', () => {
    expect(TAB_BALANCE.closingFreeNote('Friday 4 December', false)).toContain(
      TAB_CLOSE.unlocks('Friday 4 December')
    )
  })
})
