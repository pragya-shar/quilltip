// @vitest-environment happy-dom
/**
 * What the balance says from this tab's own notes, on every render and not
 * only the last one: a confirmed deposit is said to be on its way only once
 * its receipt is known to be missing (lib/pocket/addedDeposit), and a sent
 * start says nothing once the balance reads as being withdrawn
 * (lib/pocket/sentStart).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { DepositReceipt } from '@/lib/addMoney/services'
import {
  noteAddedDeposit,
  peekAddedDeposit,
  useAddedDeposit,
} from '@/lib/pocket/addedDeposit'
import {
  confirmSentStart,
  noteSentWithdrawal,
  sentWithdrawal,
} from '@/lib/pocket/balanceWithdraw'
import { useSentStart } from '@/lib/pocket/sentStart'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const WALLET = 'G'.padEnd(56, 'A')
const HASH = 'aa'.repeat(32)

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  sessionStorage.clear()
})

/** A page that only reads `useSaid`: what each render said, in order. */
function page<P extends object, T>(useSaid: (props: P) => T) {
  const said: T[] = []
  const Page = (props: P) => {
    said.push(useSaid(props))
    return null
  }
  root = createRoot(document.createElement('div'))
  return (props: P) => {
    said.length = 0
    act(() => root!.render(createElement(Page, props)))
    return [...said]
  }
}

describe('the line for a deposit Stellar testnet confirmed', () => {
  const receipt: DepositReceipt = {
    txHash: HASH,
    address: WALLET,
    amount: '89915121',
  }
  const note = () =>
    noteAddedDeposit({
      userId: 'reader',
      address: WALLET,
      hash: HASH,
      amount: receipt.amount,
      cents: 1000,
      confirmedAt: Date.now(),
    })
  const line = () =>
    page(({ receipt }: { receipt: DepositReceipt | null | undefined }) =>
      useAddedDeposit('reader', (hash) => (hash ? receipt : undefined))
    )

  it('says nothing while the receipt is not known, and then that the deposit is on its way', () => {
    note()
    const show = line()
    expect(new Set(show({ receipt: undefined }))).toEqual(new Set([null]))
    expect(show({ receipt: null }).at(-1)).toEqual({ cents: 1000 })
  })

  it('never says it of a deposit the balance already holds, and forgets the note', () => {
    note()
    const show = line()
    expect(new Set(show({ receipt: undefined }))).toEqual(new Set([null]))
    expect(new Set(show({ receipt }))).toEqual(new Set([null]))
    expect(peekAddedDeposit('reader', Date.now())).toBeNull()
  })
})

describe('the line for a withdrawal this tab started', () => {
  const start = () => {
    noteSentWithdrawal({
      kind: 'start',
      userId: 'reader',
      address: WALLET,
      hash: HASH,
      maxTime: Math.floor(Date.now() / 1000) + 300,
      nothingSent: false,
    })
  }
  const line = () =>
    page(({ closing }: { closing: boolean }) => useSentStart('reader', closing))

  it('says that it was asked for, and then that it started', () => {
    start()
    const show = line()
    expect(show({ closing: false }).at(-1)).toBe('asked')
    act(() => confirmSentStart(HASH, Date.now()))
    expect(show({ closing: false }).at(-1)).toBe('started')
  })

  it('says nothing from the first render that reads the balance as being withdrawn, nor of a balance open again after it', () => {
    start()
    confirmSentStart(HASH, Date.now())
    const show = line()
    expect(show({ closing: false }).at(-1)).toBe('started')
    expect(new Set(show({ closing: true }))).toEqual(new Set([null]))
    expect(new Set(show({ closing: false }))).toEqual(new Set([null]))
    // The sheet that follows the request still has its note.
    expect(
      sentWithdrawal(WALLET, Date.now(), undefined, 'start')
    ).toMatchObject({ hash: HASH, shown: true })
  })
})
