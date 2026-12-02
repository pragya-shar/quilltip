/**
 * Quick tips in Balance, from the server's list of approvals and this
 * browser's: this device's line, and one row per device that still has
 * quick tips. No device names exist in the code, so none is invented.
 */
import { acceptsUntilLedger, RENEW_WINDOW_LEDGERS } from '@/lib/tab-ui/key-plan'
import type { DeviceCause, DeviceKey, LedgerClock, Reading } from './services'

const LEDGER_MS = 5_000

/** The ledger now, from the indexer's latest and the time since. */
export function ledgerNow(clock: LedgerClock, now: number): number {
  return (
    clock.sequence + Math.max(0, Math.floor((now - clock.closedAt) / LEDGER_MS))
  )
}

export type DeviceRow = {
  key: DeviceKey
  /** Off in Quilltip; the wallet has not recorded it on the network. */
  unconfirmed: boolean
}

export type ThisDevice =
  | { kind: 'ready'; validUntilLedger: number; renewSoon: boolean }
  | { kind: 'needs-setup'; verb: 'set-up' | 'renew' }
  | { kind: 'checking' }
  | { kind: 'unavailable'; cause: DeviceCause }

export function thisDevice(reading: Reading, now: number): ThisDevice | null {
  const device = reading.device
  if (device === null) return null
  if (device === 'unchecked') return { kind: 'checking' }
  if (device === 'storage-unavailable')
    return { kind: 'unavailable', cause: reading.deviceCause ?? 'no-storage' }
  if (device === 'ready') {
    const key = reading.keys.find((k) => k.keyId === reading.deviceKeyId)
    if (!key || !reading.ledger) return { kind: 'checking' }
    const left =
      acceptsUntilLedger(key.validUntilLedger) - ledgerNow(reading.ledger, now)
    return {
      kind: 'ready',
      validUntilLedger: key.validUntilLedger,
      renewSoon: left <= RENEW_WINDOW_LEDGERS,
    }
  }
  return {
    kind: 'needs-setup',
    verb: device === 'expired' ? 'renew' : 'set-up',
  }
}

/**
 * Devices that still have quick tips, this one first, then the newest.
 * A key turned off in Quilltip whose end on the network has not been
 * lowered by the wallet yet stays, marked unconfirmed, until the wallet
 * confirms it or it ends.
 */
export function quickTipsRows(reading: Reading, now: number): DeviceRow[] {
  if (!reading.ledger) return []
  const current = ledgerNow(reading.ledger, now)
  return reading.keys
    .filter((k) => k.publicKey !== null && !k.retired)
    .filter((k) =>
      k.revoked
        ? k.validUntilLedger > current
        : acceptsUntilLedger(k.validUntilLedger) > current
    )
    .map((key) => ({ key, unconfirmed: key.revoked }))
    .sort(
      (a, b) =>
        Number(b.key.here) - Number(a.key.here) || b.key.keyId - a.key.keyId
    )
}

/** How many devices Balance lists before "Show all". */
export const SHORT_LIST = 5

/**
 * The short list: this device first, then the most recent others, five in
 * all; approvals turned off (confirmed or not) wait for "Show all". `more`
 * says whether "Show all" has anything to add.
 */
export function shortQuickTipsRows(
  rows: DeviceRow[],
  limit = SHORT_LIST
): { rows: DeviceRow[]; more: boolean } {
  const live = rows.filter((r) => !r.unconfirmed)
  const short = live.slice(0, limit)
  return { rows: short, more: rows.length > short.length }
}

/**
 * Whether the key a request of this sheet registered (`publicKey`, lower
 * case hex) is the key this device tips with now. `on`: listed, not
 * stopped or replaced, and this device reads it as its working key.
 * `waiting`: not listed yet, or this device is still being read. `off`:
 * anything else (stopped, replaced, or another key is this device's): the
 * sheet never says quick tips are on for it.
 */
export function sentKeyState(
  reading: Reading,
  publicKey: string
): 'on' | 'off' | 'waiting' {
  const key = reading.keys.find((k) => k.publicKey?.toLowerCase() === publicKey)
  if (!key) return 'waiting'
  if (key.revoked || key.retired) return 'off'
  if (
    reading.device === null ||
    reading.device === 'pending' ||
    reading.device === 'unchecked'
  )
    return 'waiting'
  return reading.device === 'ready' && reading.deviceKeyId === key.keyId
    ? 'on'
    : 'off'
}

/** Who sent a request: the signed-in reader and the wallet that approved. */
export type Sender = { userId: string | null; address: string }

/**
 * Whether the reading is still the reader who sent a request: the same
 * account and the same wallet. A sheet finishes a request only then.
 */
export function isSender(reading: Reading, sender: Sender): boolean {
  return reading.userId === sender.userId && reading.address === sender.address
}

/**
 * Whether another reader (or nobody) is signed in now than the one who
 * sent a request: the sheet ends that request with nothing said. A wallet
 * still loading for the same account is not a change.
 */
export function readerChanged(reading: Reading, sender: Sender): boolean {
  return (
    reading.userId !== sender.userId ||
    (reading.address !== null && reading.address !== sender.address)
  )
}

/**
 * This device's quick tips as last read, for the sheets: a completed read
 * replaces the value; a read in progress (`device` null, as each time the
 * index moves) changes nothing. The keys and the device go together, from
 * the same read; the money is always the newest. Another reader's read is
 * never carried over.
 */
export function settleReading(last: Reading | null, next: Reading): Reading {
  if (next.device !== null) return next
  if (
    !last ||
    last.device === null ||
    last.userId !== next.userId ||
    // A wallet still loading for the same account is not a change.
    (next.address !== null && last.address !== next.address)
  )
    return next
  return {
    ...next,
    // The keys of the last completed read, with whether each is turned off
    // or replaced taken from the newest list.
    keys: last.keys.map((k) => {
      const now = next.keys.find((n) => n.keyId === k.keyId)
      return now ? { ...k, revoked: now.revoked, retired: now.retired } : k
    }),
    device: last.device,
    deviceKeyId: last.deviceKeyId,
    deviceCause: last.deviceCause,
  }
}

/**
 * What a sheet may say of the new key: `sentKeyState`, but only from a
 * completed read of this device that lists it. Anything else is `waiting`:
 * nothing is claimed.
 */
export function readKeyState(
  reading: Reading,
  publicKey: string
): 'on' | 'off' | 'waiting' {
  // Not read, or a read that failed (reported as no storage): not known.
  if (reading.device === null || reading.device === 'storage-unavailable')
    return 'waiting'
  const key = reading.keys.find((k) => k.publicKey?.toLowerCase() === publicKey)
  if (!key) return 'waiting'
  // This device tips with another approval: nothing is said of this one.
  if (
    !key.revoked &&
    !key.retired &&
    reading.device === 'ready' &&
    reading.deviceKeyId !== key.keyId
  )
    return 'waiting'
  return sentKeyState(reading, publicKey)
}

/**
 * Whether this device tips now with a working approval, by a completed
 * read: ready, on a key that is listed and neither turned off nor
 * replaced.
 */
export function deviceTips(reading: Reading): boolean {
  if (reading.device !== 'ready' || reading.deviceKeyId === null) return false
  const key = reading.keys.find((k) => k.keyId === reading.deviceKeyId)
  return !!key && !key.revoked && !key.retired
}
