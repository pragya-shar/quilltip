'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { DepositReceipt } from '@/lib/addMoney/services'
import type { NoteStorage } from './balanceWithdraw'

/**
 * A deposit this tab sent and Stellar testnet confirmed, which the balance
 * read does not show yet. The network answers in seconds; the balance
 * follows once Quilltip has read the network, a minute or more later. In
 * between the page still shows the earlier figure, so it says the deposit
 * is confirmed and that the balance is updating. It names no time: how long
 * that read takes is not known.
 *
 * The note is this tab's own (session storage), by the account that sent
 * the deposit, so it holds across a reload. Another tab or device has no
 * note. It ends with the deposit's own receipt (the index applied this
 * transaction to this reader's balance), or `ADDED_DEPOSIT_MS` after the
 * confirmation, whichever comes first. One note at a time: a later deposit
 * takes its place.
 */
export type AddedDeposit = {
  /** The account that sent it. */
  userId: string
  /** The wallet it came from. */
  address: string
  hash: string
  /** Stroops deposited. */
  amount: string
  /** The dollars the reader asked to add, in cents. */
  cents: number
  /** When this tab read the network's confirmation (device ms). */
  confirmedAt: number
}

export const ADDED_DEPOSIT_KEY = 'quilltip-balance-deposit-added'

/** How long a confirmed deposit is said to be on its way to the figure. */
export const ADDED_DEPOSIT_MS = 15 * 60_000

/** The line under the figure, with the amount as the sheet said it. */
export const addedDepositWords = (amount: string) =>
  `${amount} added on Stellar testnet. Your balance is updating.`

/** Kept here too, for a browser whose storage is blocked. */
let inPage: AddedDeposit | null = null

function sessionNotes(): NoteStorage | null {
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    return null
  }
}

function stored(storage: NoteStorage | null): AddedDeposit | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(ADDED_DEPOSIT_KEY)
    const value = raw ? (JSON.parse(raw) as Partial<AddedDeposit>) : null
    return value &&
      typeof value.userId === 'string' &&
      typeof value.address === 'string' &&
      typeof value.hash === 'string' &&
      typeof value.amount === 'string' &&
      typeof value.cents === 'number' &&
      typeof value.confirmedAt === 'number'
      ? {
          userId: value.userId,
          address: value.address,
          hash: value.hash,
          amount: value.amount,
          cents: value.cents,
          confirmedAt: value.confirmedAt,
        }
      : null
  } catch {
    return null
  }
}

const listeners = new Set<() => void>()

/** Told when this page writes or clears its note (session storage tells
 * only other pages, and the note is this tab's alone). */
export function onAddedDepositChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function store(storage: NoteStorage | null, note: AddedDeposit | null) {
  inPage = note
  if (storage) {
    try {
      if (note) storage.setItem(ADDED_DEPOSIT_KEY, JSON.stringify(note))
      else storage.removeItem(ADDED_DEPOSIT_KEY)
    } catch {
      // Quota or a blocked store: the note in this page still holds.
    }
  }
  for (const listener of [...listeners]) listener()
}

/** Stellar testnet confirmed this deposit: noted for the balance outside
 * the sheet. Nothing without an account, a hash or an amount. */
export function noteAddedDeposit(
  note: Omit<AddedDeposit, 'userId'> & { userId: string | null },
  storage: NoteStorage | null = sessionNotes()
): void {
  if (!note.userId || !note.hash || !/^[1-9]\d*$/.test(note.amount)) return
  store(storage, { ...note, userId: note.userId })
}

/** The account's note while it lasts. Reads only: safe during a render. */
export function peekAddedDeposit(
  userId: string | null,
  now: number,
  storage: NoteStorage | null = sessionNotes()
): AddedDeposit | null {
  const note = stored(storage) ?? inPage
  if (!note || !userId || note.userId !== userId) return null
  return now > note.confirmedAt + ADDED_DEPOSIT_MS ? null : note
}

export function clearAddedDeposit(
  hash: string,
  storage: NoteStorage | null = sessionNotes()
): void {
  const note = stored(storage) ?? inPage
  if (note?.hash === hash) store(storage, null)
}

/** Whether the receipt is this deposit's own: its transaction, from the
 * wallet that sent it, for the amount sent. */
export const addedDepositLanded = (
  note: AddedDeposit,
  receipt: DepositReceipt | null | undefined
) =>
  !!receipt &&
  receipt.txHash === note.hash &&
  receipt.address === note.address &&
  receipt.amount === note.amount

/**
 * The confirmed deposit to say under the figure, or null. `useReceipt` is
 * the reader's own deposit by its transaction (`balance.depositReceipt`):
 * once it is in, the figure holds the deposit, and the note is cleared.
 * Null from it means the index has not applied the deposit yet.
 */
export function useAddedDeposit(
  userId: string | null,
  useReceipt: (txHash: string | null) => DepositReceipt | null | undefined
): { cents: number } | null {
  const [, readAgain] = useState(0)
  const hash = useSyncExternalStore(
    onAddedDepositChange,
    () => peekAddedDeposit(userId, Date.now())?.hash ?? null,
    () => null
  )
  const note = hash ? peekAddedDeposit(userId, Date.now()) : null
  const receipt = useReceipt(note?.hash ?? null)
  const landed = !!note && addedDepositLanded(note, receipt)
  useEffect(() => {
    if (landed && hash) clearAddedDeposit(hash)
  }, [landed, hash])
  // At its end the note is read again, and the line goes.
  useEffect(() => {
    if (!hash) return
    const now = peekAddedDeposit(userId, Date.now())
    if (!now) return
    const timer = setTimeout(
      () => readAgain((n) => n + 1),
      now.confirmedAt + ADDED_DEPOSIT_MS - Date.now() + 100
    )
    return () => clearTimeout(timer)
  }, [hash, userId])
  // Nothing is said while the receipt is not known yet: a deposit the
  // balance already holds is never said to be on its way.
  return note && receipt !== undefined && !landed ? { cents: note.cents } : null
}
