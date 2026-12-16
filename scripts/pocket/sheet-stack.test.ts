// A sheet asked for again while it is open (shell/sheetStack.ts): the one
// that shows keeps what it was opened with. Only the balance, which can stay
// open beside a page, takes the new props.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SHEET_DECLARATIONS } from '@/shell/sheets'
import { sheetStack } from '@/shell/sheetStack'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  sheetStack.closeAll()
  vi.advanceTimersByTime(1_000)
  vi.useRealTimers()
})

it('every other sheet keeps its first props on a second open', () => {
  const ids = Object.keys(SHEET_DECLARATIONS).filter((id) => id !== 'pocket')
  expect(ids).toContain('pocket-receipt')
  for (const id of ids) {
    const first = { item: 'one' }
    sheetStack.open(id, first)
    const before = sheetStack.get()
    expect(sheetStack.open(id, { item: 'two' })).toBe(true)
    expect(sheetStack.get()).toBe(before)
    expect(before.at(-1)!.props).toBe(first)
  }
})

it('the balance takes the new place to open at', () => {
  sheetStack.open('pocket')
  const next = { at: 'a-heading', since: 1 }
  sheetStack.open('pocket', next)
  const open = sheetStack.get().filter((entry) => entry.open)
  expect(open.map((entry) => entry.props)).toEqual([next])
})
