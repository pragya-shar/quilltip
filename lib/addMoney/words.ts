/**
 * The words of Add money, quick tips and turning quick tips off, and the
 * figures they carry. The reader never sees "tab", "contract", "key" or
 * "session": the balance, this device, your wallet, quick tips.
 */
import {
  formatMoney,
  formatTokenAmount,
  spokenMoney,
} from '@/lib/payments/money'
import { shortAddress } from '@/lib/payments/format'
import type { QuickTipsVariant } from './plan'

/** The network in the reader's words, from the configured network. */
export function networkName(
  setting: string | undefined = process.env.NEXT_PUBLIC_STELLAR_NETWORK
): string {
  const value = setting?.trim().toUpperCase()
  if (value === 'MAINNET') return 'Stellar mainnet'
  return 'Stellar testnet'
}

/**
 * Under the wallet choice, for a reader who may have no wallet: what a
 * wallet is for here, and, only while the passkey path is on, that it
 * needs none.
 */
export function noWalletLine(passkeyTipAvailable: boolean): string {
  const wallet =
    'A wallet holds your own testnet XLM; it is how you add money here.'
  return passkeyTipAvailable
    ? `${wallet} Practice money with a passkey needs no wallet.`
    : wallet
}

/** The one testnet line, at the foot of the sheet where money comes in. */
export const TESTNET_FOOT =
  'Quilltip runs on Stellar testnet. Tips have no cash value.'

/** The testnet line's short form, as the dock and a receipt say it
 * (`TESTNET_NOTE_SHORT`, system/components/TestnetNote): where a figure
 * shows away from a sheet's foot, in a toast. */
export const TESTNET_SHORT = 'Stellar testnet. No cash value.'

/** The one definition, in these words wherever the choice appears. */
export const QUICK_TIPS_DEFINITION =
  'Quick tips: tip from your balance on this device without approving each tip.'

export const LEDGER_FINE_PRINT =
  'The time follows Stellar testnet and can move by a few minutes.'

export const TURN_OFF_LATER =
  'You can turn quick tips off in Balance, from any device you sign in on. Signing out turns them off on this device.'

/** The Balance row for this device, its second line. */
export const OFF_WHEN_SIGNED_OUT = 'Off when you sign out.'

export const MONEY_ONLY_LINE =
  'Only money is added. This device will ask your wallet before it tips.'

/** The reader did not go on with this request. It speaks of the request
 * only: another tab can have added money meanwhile. */
export const REQUEST_ADDED_NOTHING =
  'This request was cancelled, so it added no money.'

/** While the request is built, before the wallet is asked. */
export const GETTING_REQUEST_READY = 'Getting the request ready.'

/** The same, once it takes long. A late answer still opens the review. */
export const STILL_GETTING_REQUEST_READY =
  'Still getting the request ready. It is taking longer than usual. Nothing is sent until you approve it in your wallet. You can wait, or close this and open it again.'

/** While the wallet is asked to confirm it is the reader's. The way back is
 * said: a request the wallet does not answer is the reader's to leave. */
export const LINK_WAITING =
  'Waiting for your wallet. Don’t see the request? Open your wallet. To choose another wallet, press Cancel.'
/** Over the amounts, when the reader pressed Cancel after the wallet's
 * confirmation had already reached Quilltip: the wallet is linked, and the
 * sheet says so. No money moved, as the line before it said. */
export const LINKED_AFTER_CANCEL =
  'Your wallet is linked. Its confirmation reached Quilltip before you pressed Cancel.'

/** Before an amount, and where a request that adds money is stopped
 * because the reader did not choose to cancel the withdrawal. */
export const WITHDRAWAL_UNDER_WAY =
  'A withdrawal of your balance is under way. Adding money cancels it.'

/**
 * On the review, when the withdrawal it would cancel can be made now
 * (`withdrawalReady`): what the reader has, what adding money does to it,
 * and the wait that starts over. Practice money is never paid out, so with
 * some of it in the balance only the money the reader added is named.
 */
export const withdrawalReadyLine = (days: number, practiceStays: boolean) =>
  `${practiceStays ? 'The money you added' : 'Your balance'} can now be withdrawn to your wallet. Adding money cancels the withdrawal, and your balance stays here. To withdraw it later, you start again and wait about ${days} days.`

/** The check for a withdrawal had no answer: the sentence the check itself
 * gives for a wait it could not read (lib/tab-ui/depositWithdrawal). */
export const WITHDRAWAL_UNCHECKED =
  'Quilltip couldn’t check for a withdrawal. Check your balance and try again.'

/** Before the reason, when the wallet had approved a request that the check
 * then stopped. The reader did something, and is told what became of it. */
export const APPROVED_NOT_SENT =
  'You approved this in your wallet, but Quilltip did not send it.'
/** Of this request only: another tab can have set this device up. */
export const REQUEST_SET_UP_NOTHING =
  'This request was not sent, so it set up nothing on this device.'

/** Under a line that says what a sheet waits for before its review, once
 * the wait takes long. */
export const BEFORE_REVIEW_SLOW =
  'This is taking longer than usual. Nothing is sent until you approve it in your wallet. You can wait, or close this and open it again.'
/** The same in a sheet whose first press tells Quilltip, not the wallet. */
export const BEFORE_PRESS_SLOW =
  'This is taking longer than usual. You can wait, or close this and open it again.'

/**
 * The toast when money added from a tip is in the balance and the sheet
 * closes over the tip. `amount` is the figure as shown ("≈" when it is
 * converted). The reader signed and sent a deposit (and a key with it,
 * with quick tips), so it says no tip was sent, never that nothing was.
 * It shows a figure over the page, away from the sheet's foot, so it ends
 * with the testnet line's short form.
 */
export function addedToast(
  amount: string,
  state: {
    /** With quick tips, on until a time, from a completed read of this
     * device that lists the new key. Null: nothing is said of them. */
    quickTips: { until: string } | null
    /** This device can tip now and the balance covers the tip. */
    ready: boolean
    /** The tip the balance still cannot cover, as shown ("$5"). */
    short: string | null
  }
): { title: string; description: string } {
  const parts: string[] = []
  if (state.quickTips)
    parts.push(`Quick tips are on until ${state.quickTips.until}.`)
  if (state.short) parts.push(`Still not enough to tip ${state.short}.`)
  else if (state.ready && !state.quickTips) parts.push('Ready to tip.')
  parts.push('No tip was sent.', TESTNET_SHORT)
  return { title: `${amount} added`, description: parts.join(' ') }
}

/** Add money, once added, from Balance: the quick tips line
 * (`addedOutcome` chooses it). */
export function quickTipsOnLine(until: string): string {
  return `Quick tips are on for this device until ${until}.`
}
/** A completed read: the new key is off, and no approval works here. */
export const QUICK_TIPS_OFF_HERE = 'Quick tips are not on for this device.'
/** A completed read: the new key is off; an earlier approval works here. */
export const NEW_APPROVAL_NOT_ON = 'The new approval is not on for this device.'
/** No approval works here; the new key is not this device's yet. */
export const QUICK_TIPS_SOON = 'Quick tips are turning on for this device.'
/** As above, after the wait. */
export const QUICK_TIPS_LATE = 'Balance shows quick tips once they are on.'
/** An earlier approval works here; the new one is not this device's yet. */
export const NEW_APPROVAL_SOON =
  'The new approval is turning on for this device.'
/** As above, after the wait. */
export const NEW_APPROVAL_LATE = 'Balance shows when the new approval is on.'
/** The quick tips sheet from a tip, closing after the wait: the approval
 * was confirmed; whether this device tips with it is not known yet. */
export const QUICK_TIPS_WAITED_TOAST = {
  title: 'Quick tips',
  description: 'Balance shows when quick tips are on. No tip was sent.',
}
/** As above, while an earlier approval works here. */
export const NEW_APPROVAL_WAITED_TOAST = {
  title: 'Quick tips',
  description: 'Balance shows when the new approval is on. No tip was sent.',
}

/** A set-up was signed, sent and confirmed, and its approval is not this
 * device's working one (turned off meanwhile, or replaced): never "on".
 * The approval was sent; no tip was. */
export const QUICK_TIPS_NOT_ON =
  'Quick tips did not turn on for this device. No tip was sent.'

/** The toast when quick tips are on and the sheet closes over the tip:
 * the approval was sent; no tip was. */
export function quickTipsOnToast(until: string): {
  title: string
  description: string
} {
  return {
    title: 'Quick tips are on',
    description: `Until ${until}. No tip was sent.`,
  }
}

/** "Fri 4 Dec, 14:20" in the reader's time zone. */
export function formatUntil(date: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).formatToParts(date)
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? ''
  return `${get('weekday')} ${get('day')} ${get('month')}, ${get('hour')}:${get('minute')}`
}

/** "14:02": a time of day. */
export function formatTime(at: number, timeZone?: string): string {
  return formatUntil(new Date(at), timeZone).split(', ')[1] ?? ''
}

/** The ending where another request of the reader's, in this page or
 * another tab, may still go through and add money: it speaks of the new
 * request only. */
export const OTHER_REQUEST_ENDING = 'This new request sent no money.'

/**
 * Another tab holds the reader's quick tips setup until `until` (device
 * clock): after it, this browser lets the reader set up here. No countdown:
 * the time of day, then "now" once it has passed.
 */
export function heldElsewhereWords(
  until: number,
  now: number,
  timeZone?: string
): string {
  const when = now >= until ? 'now' : `after ${formatTime(until, timeZone)}`
  return `Quick tips are being set up in another Quilltip tab. Finish there, or try again here ${when}.`
}

/** "Fri 21 Nov": a day without the time. */
export function formatDayShort(date: Date, timeZone?: string): string {
  return formatUntil(date, timeZone).split(',')[0]!
}

/** "86.5 XLM (≈ $10.40)": the cap leads in XLM, dollars beside it. */
export function capWords(spendLimit: string, capCents: number | null): string {
  const xlm = formatTokenAmount(spendLimit)
  return capCents === null
    ? xlm
    : `${xlm} (${formatMoney(capCents, { converted: true })})`
}

/** The consent line of a request that sets up or renews quick tips. */
export function consentLine(until: string, cap: string): string {
  return `Tip from your balance on this device until ${until}, up to ${cap}, without asking your wallet each time.`
}

/**
 * The approval this device holds now, which the new one replaces. Dollars
 * lead; XLM shows only where the reader's approval will show it: a wallet
 * prompt shows the exact XLM figure, so a wallet reader gets it to match
 * the two, to the seventh decimal; a passkey prompt shows no figure, so a
 * passkey reader gets dollars and the day only.
 */
export function replacesLine(input: {
  signer: 'wallet' | 'passkey'
  spendLimit: string
  capCents: number | null
  until: Date | null
  timeZone?: string
}): string {
  const lead =
    "This replaces this device's current approval, which allows up to"
  if (input.signer === 'passkey') {
    const dollars =
      input.capCents === null
        ? null
        : `about ${formatMoney(input.capCents, { converted: true }).replace('≈ ', '')}`
    const day = input.until ? formatDayShort(input.until, input.timeZone) : null
    const cap = dollars ?? capWords(input.spendLimit, null)
    return day ? `${lead} ${cap} until ${day}.` : `${lead} ${cap}.`
  }
  const cap = capWords(input.spendLimit, input.capCents)
  return input.until
    ? `${lead} ${cap} until ${formatUntil(input.until, input.timeZone)}.`
    : `${lead} ${cap}.`
}

/**
 * "$0.1234": one Lumen's price as the balance's own sheet states it (the
 * money layer's `price.perToken`, lib/payments/views.ts): four decimals,
 * floored. One price, one form.
 */
export function priceWords(priceUsd: number): string {
  return formatMoney(Math.floor(priceUsd * 10_000 + 1e-6) / 100)
}

/** "≈ $0.01": a fee in dollars, to the cent; a fee is never "$0.00". The
 * sign and its amount stay on one line. */
export function feeDollars(feeCents: number): string {
  const cents = Math.round(feeCents)
  return cents > 0
    ? formatMoney(cents, { converted: true }).replace(' ', '\u00a0')
    : 'less than $0.01'
}

/** Who pays the network fee, in the reader's words. */
export function paidByWords(paidBy: 'wallet' | 'quilltip'): string {
  return paidBy === 'quilltip' ? 'paid by Quilltip' : 'paid by your wallet'
}

/** "0.0953987 XLM (≈ $0.01), paid by your wallet": the XLM exact, to
 * match the wallet's prompt, and dollars to the cent. */
export function feeRow(
  feeStroops: string,
  feeCents: number | null,
  paidBy: 'wallet' | 'quilltip' = 'wallet'
): string {
  const xlm = formatTokenAmount(feeStroops)
  const who = paidByWords(paidBy)
  return feeCents === null
    ? `${xlm}, ${who}`
    : `${xlm} (${feeDollars(feeCents)}), ${who}`
}

/** The fee as a screen reader says it: Lumens, then the dollars the row
 * shows ("about 1 cent"), so the spoken row says what the visible one does. */
export function feeSpoken(
  feeStroops: string,
  paidBy: 'wallet' | 'quilltip' = 'wallet',
  feeCents: number | null = null
): string {
  const lumens = formatTokenAmount(feeStroops).replace('XLM', 'lumens')
  const cents = feeCents === null ? null : Math.round(feeCents)
  const dollars =
    cents === null
      ? ''
      : `, ${cents > 0 ? spokenMoney(cents, { converted: true }) : 'less than 1 cent'}`
  return `${lumens}${dollars}, ${paidByWords(paidBy)}`
}

/** "Albedo · GABC…WXYZ" */
export function fromRow(walletName: string | null, address: string): string {
  return walletName
    ? `${walletName} · ${shortAddress(address)}`
    : shortAddress(address)
}

/** State 10, said while the wallet is open. */
export function signingLine(input: {
  xlm: string
  dollars: string
  fee: string
  network: string
  quickTips: { until: string; cap: string } | null
}): string {
  const base = `Approve in your wallet. It asks you to send ${input.xlm} (${input.dollars}) to your Quilltip balance on ${input.network}`
  return input.quickTips
    ? `${base}, and to let this device tip from it until ${input.quickTips.until}, up to ${input.quickTips.cap}, plus the ${input.fee} network fee.`
    : `${base}, plus the ${input.fee} network fee.`
}

/**
 * A wallet shows a contract call's amount in stroops ("100000000"), not in
 * XLM: the sheet says what that number is.
 */
export function smallestUnitLine(stroops: string): string {
  return `Your wallet may show the amount as ${stroops}, Stellar’s smallest unit: that is ${formatTokenAmount(stroops)}.`
}

/** The reason line at the top of the quick tips sheet. */
export function whyLine(
  variant: QuickTipsVariant,
  input: { endedOn?: string | null; limitDollars?: string | null } = {}
): string {
  switch (variant) {
    case 'renew':
      return input.endedOn
        ? `Quick tips on this device ended on ${input.endedOn}. Your wallet approves each device for a few days at a time.`
        : 'Quick tips on this device ended. Your wallet approves each device for a few days at a time.'
    case 'gone':
      return 'This browser lost its approval, which happens when site data is cleared.'
    case 'revoked':
      return 'The approval for this device was turned off.'
    case 'stopped':
      return 'Quick tips stopped on this device after a check did not match. Your balance is safe.'
    case 'limit':
      return input.limitDollars
        ? `This device has tipped ${input.limitDollars}, the most its approval allows.`
        : 'This device has tipped the most its approval allows.'
    case 'pending':
      return 'Setting up quick tips on this device is being confirmed on Stellar testnet. They turn on by themselves; nothing else is asked of you.'
    case 'set-up':
      return 'Quick tips are not set up on this device yet.'
  }
}

/** What the wallet signs for quick tips alone (state 2). */
export function quickTipsSignsLine(until: string, cap: string): string {
  return `Your wallet signs one thing: this device may tip from your balance until ${until}, up to ${cap}, without asking your wallet each time. No money leaves your balance, and it does not send your tip; you tap Tip after.`
}

export function quickTipsSigningLine(network: string): string {
  return `Approve in your wallet. It asks you to allow this device to tip from your Quilltip balance on ${network}. It sends no money.`
}

/** The one sentence for a browser that cannot keep quick tips (no Web
 * Locks): Balance, the review, the quick tips sheet and the older screen. */
export const QUICK_TIPS_NOT_HERE =
  'This browser cannot use quick tips. An updated browser can.'

/** When this browser's crypto or key storage cannot keep a protected key
 * (WebCrypto Ed25519 unsupported or CryptoKey cloning refused twice): never
 * promises an updated browser can, because some embedders cannot. */
export const QUICK_TIPS_ENGINE = 'This browser cannot use quick tips.'

/** When key-making failed transiently (`CRYPTO_UNAVAILABLE`): may work on a
 * later try, so never says this browser cannot use quick tips. */
export const QUICK_TIPS_FAILED =
  'Quick tips could not be set up on this device.'

export const QUICK_TIPS_KEY_REFUSED =
  'Quick tips need a protected key. This key wasn’t accepted.'

/** In its place, where this browser keeps no storage for quick tips. */
export const QUICK_TIPS_PRIVATE =
  'This browser cannot save what quick tips need on this device. Allowing site data for Quilltip, or another browser, may fix this.'

export type NoKeyCause = 'no-lock' | 'no-storage' | 'engine' | 'failed'

/** The sentence for why this browser keeps no key. */
export function noKeyHere(cause: NoKeyCause): string {
  switch (cause) {
    case 'no-lock':
      return QUICK_TIPS_NOT_HERE
    case 'engine':
      return QUICK_TIPS_ENGINE
    case 'failed':
      return QUICK_TIPS_FAILED
    case 'no-storage':
      return QUICK_TIPS_PRIVATE
  }
}

/** The review, in place of the consent, where this browser keeps no key. */
export function noKeyReviewLine(cause: NoKeyCause): string {
  return `${noKeyHere(cause)} Adding money works as usual.`
}

/** This device is being read (or read again). */
export const CHECKING_DEVICE = 'Checking this device with Stellar testnet.'

/** The balance sheet's quick tips line. */
export function balanceQuickTipsLine(
  state:
    | { kind: 'ready'; until: string; renewSoon: boolean }
    | { kind: 'needs-setup' }
    | { kind: 'checking' }
    | { kind: 'unavailable'; cause: 'no-lock' | 'no-storage' }
): string {
  switch (state.kind) {
    case 'ready':
      return state.renewSoon
        ? `Quick tips on this device end ${state.until}.`
        : `Quick tips are on for this device until ${state.until}.`
    case 'needs-setup':
      return `Quick tips are not set up on this device. ${QUICK_TIPS_DEFINITION}`
    case 'checking':
      return CHECKING_DEVICE
    case 'unavailable':
      return noKeyHere(state.cause)
  }
}
