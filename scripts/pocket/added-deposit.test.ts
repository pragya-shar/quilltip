import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ADDED_DEPOSIT_KEY,
  ADDED_DEPOSIT_MS,
  addedDepositLanded,
  addedDepositWords,
  clearAddedDeposit,
  noteAddedDeposit,
  onAddedDepositChange,
  peekAddedDeposit,
} from '@/lib/pocket/addedDeposit'

const NOW = 1_800_000_000_000
const READER = 'G'.padEnd(56, 'A')

function memory() {
  const items = new Map<string, string>()
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  }
}

const deposit = {
  userId: 'reader',
  address: READER,
  hash: 'aa'.repeat(32),
  amount: '89915121',
  cents: 1000,
  confirmedAt: NOW,
}

describe('the note of a deposit Stellar testnet confirmed', () => {
  // The module keeps the note in the page too: each case ends with none.
  afterEach(() => {
    clearAddedDeposit(deposit.hash, null)
    clearAddedDeposit('bb'.repeat(32), null)
  })

  it('keeps the account, the wallet, the transaction, the amounts and the time, and nothing else', () => {
    const storage = memory()
    noteAddedDeposit(deposit, storage)
    expect(JSON.parse(storage.items.get(ADDED_DEPOSIT_KEY)!)).toEqual(deposit)
    expect(peekAddedDeposit('reader', NOW, storage)).toEqual(deposit)
  })

  it('speaks only to the account that sent it', () => {
    const storage = memory()
    noteAddedDeposit(deposit, storage)
    expect(peekAddedDeposit('another-reader', NOW, storage)).toBeNull()
    expect(peekAddedDeposit(null, NOW, storage)).toBeNull()
  })

  it('lasts past the request’s own time bound, and ends 15 minutes after the confirmation', () => {
    const storage = memory()
    noteAddedDeposit(deposit, storage)
    expect(ADDED_DEPOSIT_MS).toBe(15 * 60_000)
    expect(peekAddedDeposit('reader', NOW + 6 * 60_000, storage)).toEqual(
      deposit
    )
    expect(peekAddedDeposit('reader', NOW + ADDED_DEPOSIT_MS, storage)).toEqual(
      deposit
    )
    expect(
      peekAddedDeposit('reader', NOW + ADDED_DEPOSIT_MS + 1, storage)
    ).toBeNull()
  })

  it('notes nothing without an account, a transaction or an amount', () => {
    const storage = memory()
    noteAddedDeposit({ ...deposit, userId: null }, storage)
    noteAddedDeposit({ ...deposit, hash: '' }, storage)
    noteAddedDeposit({ ...deposit, amount: '0' }, storage)
    noteAddedDeposit({ ...deposit, amount: '-5' }, storage)
    noteAddedDeposit({ ...deposit, amount: '1.5' }, storage)
    expect(storage.items.size).toBe(0)
    expect(peekAddedDeposit('reader', NOW, storage)).toBeNull()
  })

  it('is cleared by its own transaction only, and a later deposit takes its place', () => {
    const storage = memory()
    noteAddedDeposit(deposit, storage)
    clearAddedDeposit('bb'.repeat(32), storage)
    expect(peekAddedDeposit('reader', NOW, storage)).toEqual(deposit)
    const later = { ...deposit, hash: 'bb'.repeat(32), cents: 500 }
    noteAddedDeposit(later, storage)
    expect(peekAddedDeposit('reader', NOW, storage)).toEqual(later)
    clearAddedDeposit(later.hash, storage)
    expect(peekAddedDeposit('reader', NOW, storage)).toBeNull()
    expect(storage.items.size).toBe(0)
  })

  it('reads a stored value of another shape as no note', () => {
    for (const raw of [
      'not json',
      '{}',
      'null',
      JSON.stringify({ ...deposit, cents: '1000' }),
      JSON.stringify({ ...deposit, confirmedAt: undefined }),
      JSON.stringify({ ...deposit, userId: 7 }),
    ]) {
      const storage = memory()
      storage.items.set(ADDED_DEPOSIT_KEY, raw)
      expect(peekAddedDeposit('reader', NOW, storage)).toBeNull()
    }
  })

  it('holds in the page when the browser keeps no storage, or refuses the write', () => {
    noteAddedDeposit(deposit, null)
    expect(peekAddedDeposit('reader', NOW, null)).toEqual(deposit)
    clearAddedDeposit(deposit.hash, null)
    expect(peekAddedDeposit('reader', NOW, null)).toBeNull()
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota')
      },
      removeItem: () => {},
    }
    noteAddedDeposit(deposit, full)
    expect(peekAddedDeposit('reader', NOW, full)).toEqual(deposit)
  })

  it('tells the page when the note is written and when it is cleared', () => {
    const storage = memory()
    const told = vi.fn()
    const stop = onAddedDepositChange(told)
    noteAddedDeposit(deposit, storage)
    expect(told).toHaveBeenCalledTimes(1)
    clearAddedDeposit(deposit.hash, storage)
    expect(told).toHaveBeenCalledTimes(2)
    stop()
    noteAddedDeposit(deposit, storage)
    expect(told).toHaveBeenCalledTimes(2)
  })

  it('ends on the deposit’s own receipt: its transaction, its wallet and its amount', () => {
    const receipt = {
      txHash: deposit.hash,
      address: deposit.address,
      amount: deposit.amount,
    }
    expect(addedDepositLanded(deposit, receipt)).toBe(true)
    expect(addedDepositLanded(deposit, null)).toBe(false)
    expect(addedDepositLanded(deposit, undefined)).toBe(false)
    expect(
      addedDepositLanded(deposit, { ...receipt, txHash: 'bb'.repeat(32) })
    ).toBe(false)
    expect(addedDepositLanded(deposit, { ...receipt, address: 'GOTHER' })).toBe(
      false
    )
    expect(addedDepositLanded(deposit, { ...receipt, amount: '1' })).toBe(false)
  })

  it('says the amount, the network and that the figure follows', () => {
    expect(addedDepositWords('$10.00')).toBe(
      '$10.00 added on Stellar testnet. Your balance shows it in a few minutes.'
    )
  })
})
