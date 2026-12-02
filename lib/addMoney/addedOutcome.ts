/**
 * Add money once added, and the quick tips sheet once its approval is
 * confirmed: what the sheet says, from one place. The line, the toast,
 * the problem, whether the sheet closes and whether it still waits all
 * come from `addedOutcome`, a pure function of the state; the components
 * only render the outcome, and their 20 s timers ask the same function.
 *
 * Claims about quick tips come only from a completed read of this device
 * (`device` other than `not-read` and `read-failed`). Every toast follows
 * this deposit's own receipt and says no tip was sent.
 */
import { baseUnitsToCents } from '@/lib/payments/money'
import type { Reading } from './services'
import {
  CHECKING_DEVICE,
  NEW_APPROVAL_LATE,
  NEW_APPROVAL_NOT_ON,
  NEW_APPROVAL_SOON,
  NEW_APPROVAL_WAITED_TOAST,
  QUICK_TIPS_LATE,
  QUICK_TIPS_NOT_ON,
  QUICK_TIPS_WAITED_TOAST,
  QUICK_TIPS_OFF_HERE,
  QUICK_TIPS_SOON,
  addedToast,
  quickTipsOnLine,
  quickTipsOnToast,
} from './words'

/** How long the sheet waits for this device to read the new key. */
export const ADDED_WAIT_MS = 20_000

export type AddedInput = {
  /** Where the sheet opened. */
  path: 'balance' | 'tip'
  /** What the reader signed and sent: Add money's deposit, with or
   * without a key, or the quick tips sheet's key alone. */
  signed: 'money' | 'money-and-key' | 'key'
  /** The new key in the server's list: not there yet, there and working,
   * turned off, or replaced. Ignored for money only. */
  newKey: 'not-listed' | 'on' | 'off' | 'retired'
  /**
   * This device, by its last completed read: not read yet (or still being
   * read), the read failed, it tips with the new key, it tips with another
   * approval, or it does not tip.
   */
  device: 'not-read' | 'read-failed' | 'tips-new' | 'tips-other' | 'no-tip'
  /** The balance after this deposit against the tip (from a tip only). */
  balance: 'covers' | 'short' | 'unknown'
  /** The limit left on the approval this device tips with, against the
   * tip, when both are known. */
  room: 'covers' | 'short' | 'unknown'
  /** This request's own confirmation is in: from a tip, the deposit's
   * receipt (Add money); the confirmed approval (quick tips, both paths). */
  receipt: boolean
  /** The wait is over (ADDED_WAIT_MS since the step began). */
  late: boolean
}

export type AddedOutcome = {
  /** The line in the sheet: from Balance, the quick tips line; from a
   * tip, while it waits after the receipt, what it waits for. Or none. */
  line: string | null
  /** The toast as the sheet closes (from a tip), or none. */
  toast: { title: string; description: string } | null
  /** The sheet closes by itself now. */
  closes: boolean
  /** The outcome can still change by itself: the wait runs. */
  waiting: boolean
  /** The quick tips sheet: the set-up is confirmed and its key is not on
   * here; what to say, and whether Try again can help. */
  problem: { body: string; action: 'try-again' | 'none' } | null
}

/** What a completed read says of the new key. */
export type KeyNews = 'on' | 'off' | 'pending' | 'unknown'

/** What a completed read of this device says of the new key: the one
 * place the sheets decide it (Add money and quick tips). */
export function keyNews(
  input: Pick<AddedInput, 'signed' | 'newKey' | 'device'>
): KeyNews {
  if (input.signed === 'money') return 'unknown'
  if (input.device === 'not-read' || input.device === 'read-failed')
    return 'unknown'
  if (input.newKey === 'off' || input.newKey === 'retired') return 'off'
  if (input.newKey === 'on' && input.device === 'tips-new') return 'on'
  // Listed and working, but this device has no working key: it lost it.
  if (input.newKey === 'on' && input.device === 'no-tip') return 'off'
  // Not listed yet, or listed while this device still tips with another
  // approval: the new one is not this device's yet.
  return 'pending'
}

export function addedOutcome(
  input: AddedInput,
  /** Words: the amount added ("$10.00"), the new key's end, the tip. */
  words: { amount: string; until: string | null; tip: string | null }
): AddedOutcome {
  if (input.signed === 'key') return quickTipsOutcome(input, words.until)
  const news = keyNews(input)
  const earlierWorks = input.device === 'tips-other'

  // The line, from Balance, with quick tips.
  let line: string | null = null
  if (input.path === 'balance' && input.signed === 'money-and-key') {
    if (news === 'on' && words.until) line = quickTipsOnLine(words.until)
    else if (news === 'off')
      line = earlierWorks ? NEW_APPROVAL_NOT_ON : QUICK_TIPS_OFF_HERE
    else if (news === 'pending')
      line = earlierWorks
        ? input.late
          ? NEW_APPROVAL_LATE
          : NEW_APPROVAL_SOON
        : input.late
          ? QUICK_TIPS_LATE
          : QUICK_TIPS_SOON
    // Not read, or the read failed: nothing is claimed.
  }

  // The toast, from a tip, once this deposit's receipt is in.
  const final = news === 'on' || news === 'off' || input.signed === 'money'
  const closes = input.path === 'tip' && input.receipt && (final || input.late)
  let toast: AddedOutcome['toast'] = null
  if (closes) {
    const on = news === 'on' && words.until !== null
    // This device tips, with room left on the approval it tips with: its
    // own (money only) or the new one (a new key's limit is the balance
    // after, at most $50, so it can be below the tip).
    const tipsHere =
      (input.signed === 'money' ? input.device === 'tips-other' : on) &&
      input.room !== 'short'
    toast = addedToast(words.amount, {
      quickTips: on ? { until: words.until! } : null,
      ready: input.balance === 'covers' && tipsHere,
      short: input.balance === 'short' ? words.tip : null,
    })
  }

  // It still waits while something it would say can change by itself.
  const waiting =
    !input.late &&
    (input.path === 'tip'
      ? input.receipt && !closes
      : input.signed === 'money-and-key' && news === 'pending')

  // From a tip, while it waits after the receipt: what it waits for, not
  // the network (the deposit is in).
  if (input.path === 'tip' && waiting)
    line =
      news === 'pending'
        ? earlierWorks
          ? NEW_APPROVAL_SOON
          : QUICK_TIPS_SOON
        : CHECKING_DEVICE
  return { line, toast, closes, waiting, problem: null }
}

/** The quick tips sheet, once its approval is confirmed (`receipt`). */
function quickTipsOutcome(
  input: AddedInput,
  until: string | null
): AddedOutcome {
  const none = {
    line: null,
    toast: null,
    closes: false,
    waiting: false,
    problem: null,
  }
  // Not confirmed yet: the sheet waits for the network, not for this.
  if (!input.receipt) return none
  const news = keyNews(input)
  const earlierWorks = input.device === 'tips-other'
  if (news === 'on' && until)
    return input.path === 'tip'
      ? { ...none, closes: true, toast: quickTipsOnToast(until) }
      : { ...none, line: quickTipsOnLine(until) }
  if (news === 'off')
    return {
      ...none,
      // Another approval works here: asking for a second would not help.
      problem: earlierWorks
        ? { body: NEW_APPROVAL_NOT_ON, action: 'none' }
        : { body: QUICK_TIPS_NOT_ON, action: 'try-again' },
    }
  // Not this device's yet, or not known: wait, then end with true words.
  if (input.late)
    return input.path === 'tip'
      ? {
          ...none,
          closes: true,
          toast: earlierWorks
            ? NEW_APPROVAL_WAITED_TOAST
            : QUICK_TIPS_WAITED_TOAST,
        }
      : { ...none, line: earlierWorks ? NEW_APPROVAL_LATE : QUICK_TIPS_LATE }
  return {
    ...none,
    waiting: true,
    line:
      news === 'pending'
        ? earlierWorks
          ? NEW_APPROVAL_SOON
          : QUICK_TIPS_SOON
        : CHECKING_DEVICE,
  }
}

/** The input, from the sheet's reading (this device's quick tips as last
 * read) and the request. */
export function addedInput(args: {
  path: 'balance' | 'tip'
  /** The quick tips sheet: the key alone was signed. */
  keyOnly?: boolean
  /** The new key's public key (lower case hex), or null for money only. */
  publicKey: string | null
  /** The reading, settled (`settleReading`), or undefined while loading. */
  known: Reading | undefined
  /** The tip, in cents, from a tip. */
  needCents: number | null
  receipt: boolean
  late: boolean
}): AddedInput {
  const { known, publicKey, needCents } = args
  const key = publicKey
    ? known?.keys.find((k) => k.publicKey?.toLowerCase() === publicKey)
    : undefined
  const newKey: AddedInput['newKey'] = !key
    ? 'not-listed'
    : key.retired
      ? 'retired'
      : key.revoked
        ? 'off'
        : 'on'
  let device: AddedInput['device'] = 'not-read'
  if (known && known.device !== null) {
    if (known.device === 'storage-unavailable') device = 'read-failed'
    // A key made here and not listed yet: a completed read, and this
    // device does not tip yet.
    else if (known.device === 'pending') device = 'no-tip'
    else if (known.device === 'unchecked') device = 'not-read'
    else if (known.device === 'ready' && known.deviceKeyId !== null) {
      const working = known.keys.find((k) => k.keyId === known.deviceKeyId)
      if (!working || working.revoked || working.retired) device = 'no-tip'
      else if (key && working.keyId === key.keyId) device = 'tips-new'
      else device = 'tips-other'
    } else device = 'no-tip'
  }
  const price = known?.priceUsd ?? null
  const cents = (units: string) =>
    price === null ? null : baseUnitsToCents(BigInt(units), price)
  const compare = (have: number | null): 'covers' | 'short' | 'unknown' =>
    have === null || needCents === null
      ? 'unknown'
      : have >= needCents
        ? 'covers'
        : 'short'
  const balance = known ? compare(cents(known.available)) : 'unknown'
  const working =
    known?.deviceKeyId != null
      ? known.keys.find((k) => k.keyId === known.deviceKeyId)
      : undefined
  const room =
    working?.spendLimit != null && working.acceptedTotal != null
      ? compare(
          cents(
            (
              BigInt(working.spendLimit) - BigInt(working.acceptedTotal)
            ).toString()
          )
        )
      : 'unknown'
  return {
    path: args.path,
    signed: args.keyOnly ? 'key' : publicKey ? 'money-and-key' : 'money',
    newKey,
    device,
    balance,
    room,
    receipt: args.receipt,
    late: args.late,
  }
}
