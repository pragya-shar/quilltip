/**
 * The first tip's start shown in place (shell/firstTipBar.ts
 * `startFirstTipHere`): the wallet tip sheet's "No wallet yet" takes the
 * next signed-out opening of a first tip, once, instead of the first-tip
 * sheet; a signed-in opening, a let-go taker and every later opening open
 * the first-tip sheet as before.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { FIRST_TIP_SHEET, firstTip, firstTipWriter } from '@/shell/firstTip'
import {
  firstTipStartable,
  openFirstTip,
  startFirstTipHere,
} from '@/shell/firstTipBar'
import { sheetStack } from '@/shell/sheetStack'

const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'It is the line.', startOffset: 0, endOffset: 15 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
})

const firstTipSheetOpen = () => sheetStack.isOpen(FIRST_TIP_SHEET)

beforeEach(() => {
  firstTip.setEnabled(true)
  firstTipWriter.set({ phase: 'idle' })
})
afterEach(() => {
  sheetStack.close(FIRST_TIP_SHEET)
  vi.restoreAllMocks()
})

describe('the first tip started in place', () => {
  test('the next signed-out opening goes to the taker, once, with its options', () => {
    const take = vi.fn()
    startFirstTipHere(take)
    expect(
      openFirstTip(intent, { anchor: 's-1-2', articleTitle: 'The ledger' })
    ).toBe(true)
    expect(take).toHaveBeenCalledTimes(1)
    expect(take).toHaveBeenCalledWith(intent, {
      anchor: 's-1-2',
      articleTitle: 'The ledger',
    })
    expect(firstTipSheetOpen()).toBe(false)
    // Taken once: the next opening is the first-tip sheet's.
    expect(openFirstTip(intent)).toBe(true)
    expect(take).toHaveBeenCalledTimes(1)
    expect(firstTipSheetOpen()).toBe(true)
  })

  test('a signed-in opening is never taken', () => {
    const take = vi.fn()
    const letGo = startFirstTipHere(take)
    expect(openFirstTip(intent, { signedIn: true })).toBe(true)
    expect(take).not.toHaveBeenCalled()
    expect(firstTipSheetOpen()).toBe(true)
    letGo()
  })

  test('a taker let go takes nothing; a newer taker is not let go by an older one', () => {
    const old = vi.fn()
    const letOldGo = startFirstTipHere(old)
    letOldGo()
    expect(openFirstTip(intent)).toBe(true)
    expect(old).not.toHaveBeenCalled()
    sheetStack.close(FIRST_TIP_SHEET)

    const first = vi.fn()
    const letFirstGo = startFirstTipHere(first)
    const second = vi.fn()
    startFirstTipHere(second)
    letFirstGo()
    openFirstTip(intent)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  test('with the path off nothing is taken, and nothing is startable', () => {
    firstTip.setEnabled(false)
    const take = vi.fn()
    const letGo = startFirstTipHere(take)
    expect(firstTipStartable()).toBe(false)
    expect(openFirstTip(intent)).toBe(false)
    expect(take).not.toHaveBeenCalled()
    letGo()
  })

  test('startable only with no first tip under way', () => {
    expect(firstTipStartable()).toBe(true)
    firstTipWriter.set({
      phase: 'opening',
      id: 'run-1',
      articleId: 'a1',
      passage: null,
      amount: { cents: 100, display: '$1.00' },
      detail: '',
    })
    expect(firstTipStartable()).toBe(false)
  })
})
