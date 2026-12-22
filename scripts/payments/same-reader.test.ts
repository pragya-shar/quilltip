/**
 * A reader's figures through a new session of their own
 * (lib/payments/sameReader.ts): what they last saw stays drawn while the
 * store waits for the new session, never for another reader, never past its
 * limit, and nothing of it sends a tip.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOLD_LIMIT_MS, holdFigures } from '@/lib/payments/sameReader'
import {
  figuresOf,
  paymentsStore,
  readerIn,
  type PaymentsState,
} from '@/lib/payments/store'

const A1 = 'reader-a|session-1'
const A2 = 'reader-a|session-2'
const B1 = 'reader-b|session-9'

const view = (name: string) => ({ name }) as never
const four = (name: string) => ({
  balance: view(`${name} balance`),
  readerActivity: view(`${name} reader`),
  writerActivity: view(`${name} writer`),
  earnings: view(`${name} earnings`),
})
const signedInAs = (pair: string, figures: Partial<PaymentsState>) => {
  paymentsStore.setAuth('signed-in')
  paymentsStore.setSession(pair)
  paymentsStore.set({ owner: pair, ...figures })
}
const drawn = () => figuresOf(paymentsStore.get())
/** The holds of this case, each ended after it. */
let ends: (() => void)[]
const hold = (reader: string) => {
  const end = holdFigures(reader)
  ends.push(end)
  return end
}
const nothing = {
  balance: null,
  readerActivity: null,
  writerActivity: null,
  earnings: null,
  tips: {},
}

beforeEach(() => {
  ends = []
  vi.useFakeTimers()
  signedInAs(A1, { ...four('first'), tips: { dock: view('dock') } })
})
afterEach(() => {
  ends.forEach((end) => end())
  vi.runAllTimers()
  paymentsStore.setAuth('signed-out')
  paymentsStore.setSession(null)
  vi.useRealTimers()
})

describe('with nothing held', () => {
  it("draws the store's own figures, and none for a session they are not of", () => {
    expect(drawn()).toMatchObject(four('first'))
    expect(readerIn(paymentsStore.get())).toBe('reader-a')
    paymentsStore.setSession(A2)
    expect(drawn()).toEqual(nothing)
    expect(readerIn(paymentsStore.get())).toBeNull()
  })
})

describe('held through a sign-in', () => {
  it('keeps what the reader saw until the new session has every figure', () => {
    const end = hold('reader-a')
    paymentsStore.setSession(A2)
    expect(paymentsStore.get().balance).toBeNull()
    expect(drawn()).toMatchObject({
      ...four('first'),
      tips: { dock: view('dock') },
    })
    expect(readerIn(paymentsStore.get())).toBe('reader-a')
    end()
    // Three of the four are here: the fourth is still the held one.
    const { earnings, ...three } = four('second')
    paymentsStore.set({ owner: A2, ...three })
    expect(drawn()).toMatchObject({
      ...three,
      ...{ earnings: four('first').earnings },
    })
    paymentsStore.set({ earnings })
    expect(drawn()).toMatchObject(four('second'))
    // Ended: the next gap shows none.
    paymentsStore.setSession('reader-a|session-3')
    expect(drawn()).toEqual(nothing)
  })

  it('ends at once when no new session came', () => {
    hold('reader-a')()
    paymentsStore.setSession(A2)
    expect(drawn()).toEqual(nothing)
  })

  it('stands while the press goes on, and past it for its limit only', () => {
    const end = hold('reader-a')
    paymentsStore.setSession(A2)
    vi.advanceTimersByTime(10 * HOLD_LIMIT_MS)
    expect(drawn()).toMatchObject(four('first'))
    end()
    vi.advanceTimersByTime(HOLD_LIMIT_MS - 1)
    expect(drawn()).toMatchObject(four('first'))
    const told = vi.fn()
    const stop = paymentsStore.subscribe(told)
    vi.advanceTimersByTime(1)
    stop()
    expect(drawn()).toEqual(nothing)
    expect(told).toHaveBeenCalled()
  })

  it('a hold that ends late never ends the next one', () => {
    const first = hold('reader-a')
    paymentsStore.setSession(A2)
    first()
    // The balance is here and the rest is not: the first one still waits
    // when the next press holds what it sees.
    paymentsStore.set({ owner: A2, balance: view('second balance') })
    hold('reader-a')
    paymentsStore.setSession('reader-a|session-3')
    vi.advanceTimersByTime(HOLD_LIMIT_MS)
    expect(drawn().balance).toEqual(view('second balance'))
  })
})

describe('never for anyone else', () => {
  it('shows none of it for another reader, a sign-out or no token', () => {
    hold('reader-a')
    paymentsStore.setSession(B1)
    expect(drawn()).toEqual(nothing)
    expect(readerIn(paymentsStore.get())).toBeNull()
    paymentsStore.setSession(null)
    expect(drawn()).toEqual(nothing)
    paymentsStore.setSession(A2)
    paymentsStore.setAuth('signed-out')
    expect(drawn()).toMatchObject(nothing)
    expect(readerIn(paymentsStore.get())).toBeNull()
  })

  it("holds nothing where the store has none of that reader's", () => {
    hold('reader-b')
    paymentsStore.setSession(B1)
    expect(drawn()).toEqual(nothing)
    // A balance not read yet is nothing to keep.
    signedInAs(A1, { ...four('first'), balance: null })
    hold('reader-a')
    paymentsStore.setSession(A2)
    expect(drawn()).toEqual(nothing)
  })

  it("keeps a figure the reader's next session has, never the held one over it", () => {
    hold('reader-a')
    paymentsStore.setSession(A2)
    paymentsStore.set({ owner: A2, balance: view('new balance') })
    expect(drawn().balance).toEqual(view('new balance'))
    expect(drawn().earnings).toEqual(four('first').earnings)
  })
})
