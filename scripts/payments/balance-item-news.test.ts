// @vitest-environment happy-dom
/**
 * The dot on the dock's balance: tips to a writer, or a writer's thanks,
 * that this browser has not shown. It is there in the same visit as Today's
 * answers, belongs to the account signed in now, is said in words, opens the
 * balance at what is new, and is over once Balance or Today showed it. It
 * reads what Today left and asks for nothing.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  writeRowsMemory,
  type RowsMemory,
} from '../../components/today/rowsMemory'
import { noteThanksSeen } from '../../components/today/thanksSeen'
import { noteTipsSeen } from '../../components/today/tipsSeen'
import { convertedMoney } from '../../lib/payments/money'
import { paymentsStore } from '../../lib/payments/store'
import { BalanceSourceContext, type BalanceReading } from '../../shell/balance'
import { BalanceItem } from '../../shell/BalanceItem'
import { sheetStack } from '../../shell/sheetStack'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const READING: BalanceReading = {
  auth: 'signed-in',
  status: 'ready',
  available: convertedMoney(254),
}
/** A writer thanked the person for an old tip. */
const THANKED = { at: 950, tip: 'receipt21' }
/** What Today's answers left for this account. */
const left = (kinds: Partial<RowsMemory>, account = 'person1') =>
  act(() =>
    writeRowsMemory(localStorage, {
      account,
      draft: false,
      latest: null,
      tips: false,
      thanks: false,
      followed: null,
      ...kinds,
    })
  )

let root: Root
beforeEach(async () => {
  localStorage.clear()
  paymentsStore.set({ auth: 'signed-in', session: 'person1|s1' })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  act(() => sheetStack.closeAll())
  document.body.innerHTML = ''
})

async function draw(reading: BalanceReading = READING) {
  await act(async () =>
    root.render(
      h(
        BalanceSourceContext.Provider,
        { value: () => reading },
        h(BalanceItem, { className: 'qt-navbar__item' })
      )
    )
  )
  await act(() => vi.dynamicImportSettled())
}
const item = () =>
  document.querySelector<HTMLAnchorElement>('a[data-when="held"]')!
const dot = () => document.querySelector('.qt-balance-news') !== null
const name = () => item().getAttribute('aria-label')
const press = () => act(() => item().click())
const opened = () =>
  sheetStack
    .get()
    .filter((entry) => entry.open)
    .map((entry) => (entry.props as { at: string } | undefined)?.at ?? null)
/** The tip the open balance was opened for. */
const tip = () =>
  (sheetStack.get().find((entry) => entry.open)!.props as { tip?: string }).tip

describe('the dot on the balance', () => {
  it('comes when Today’s answers do, in the same visit, and is said in words', async () => {
    await draw()
    expect(dot()).toBe(false)
    expect(name()).toBe('Balance, about 2 dollars 54. Open balance')
    left({ tips: true })
    expect(dot()).toBe(true)
    expect(name()).toBe(
      'Balance, about 2 dollars 54. New tips to you. Open balance'
    )
    left({ thanks: THANKED })
    expect(name()).toBe(
      'Balance, about 2 dollars 54. A writer thanked you. Open balance'
    )
    left({ draft: true, latest: 'article1' })
    expect(dot()).toBe(false)
  })

  it('opens the balance at the new tips first, else at the tips that were thanked', async () => {
    left({ tips: true, thanks: THANKED })
    await draw()
    press()
    expect(opened()).toEqual(['pocket-activity-writer'])
    expect(tip()).toBeUndefined()
    // Open already: a press closes it, as ever.
    press()
    expect(opened()).toEqual([])
    left({ thanks: THANKED })
    press()
    expect(opened()).toEqual(['pocket-activity-reader'])
    // And the tip it was said for, which the list may not hold.
    expect(tip()).toBe('receipt21')
    press()
    // A record, or a server, that does not say which: at the list.
    left({ thanks: { at: 0, tip: null } })
    press()
    expect(opened()).toEqual(['pocket-activity-reader'])
    expect(tip()).toBeUndefined()
    press()
    left({})
    press()
    expect(opened()).toEqual([null])
  })

  it('is over once what is new was shown, here or in another tab', async () => {
    left({ tips: true, thanks: THANKED })
    await draw()
    act(() => noteTipsSeen('person1', 900))
    expect(name()).toContain('A writer thanked you')
    // An older thanks is not the one that waits.
    act(() => noteThanksSeen('person1', 949))
    expect(dot()).toBe(true)
    act(() => noteThanksSeen('person1', 950))
    expect(dot()).toBe(false)
    left({ tips: true })
    expect(dot()).toBe(true)
    localStorage.clear()
    act(() => void window.dispatchEvent(new Event('storage')))
    expect(dot()).toBe(false)
  })

  it('never shows one person what waits for another', async () => {
    left({ tips: true }, 'person2')
    await draw()
    expect(dot()).toBe(false)
    left({ tips: true })
    expect(dot()).toBe(true)
    await act(async () => paymentsStore.set({ session: 'person3|s2' }))
    expect(dot()).toBe(false)
    expect(name()).not.toContain('New tips')
  })

  it('is not there signed out, nor while nobody is known to be signed in', async () => {
    left({ tips: true })
    for (const auth of ['signed-out', 'loading'] as const) {
      act(() => paymentsStore.set({ auth }))
      await draw({ auth, status: 'loading', available: null })
      expect(dot()).toBe(false)
      expect(name()).toBe('Balance. Open balance')
    }
  })
})
