/**
 * What this browser will sign for a balance tip, decided here and never by
 * the server: the server's answers are checked against facts this browser
 * holds before any voucher is signed.
 *
 * - The price: the session's price for this build's Tab token, inside a
 *   fixed range, and near the price this browser last tipped or loaded at
 *   (the price memory, kept per reader in this browser's storage).
 * - The token: the price belongs to the token the Tab contract moves, the
 *   network's native asset contract, committed per network
 *   (lib/payments/tokenSetting.ts).
 * - The amount: at most 1.1 times (`AMOUNT_SLACK_TENTHS`) the reader's cents at that
 *   checked price, and at least that amount divided by 1.1: a prepare priced
 *   far above the press's price names too little for the press.
 * - The writer: the payout address the article page was rendered with.
 *
 * The amount and the writer are checked against the prepared tip in
 * `signTabTip` (`maxAmount`, `minAmount`, `writer`), the least after the
 * prepare's own checks; the price and the token before the prepare is
 * asked for.
 */
import type { Cents } from './types'
import { centsToBaseUnits } from './money'

export { buildTokenContractId } from './tokenSetting'

/** USD per XLM: a price outside this is refused whatever the memory says. */
export const PRICE_MIN_USD = 0.01
export const PRICE_MAX_USD = 10

/** The prepared amount may exceed the press's estimate by 10 % (the price
 * can move between the press and the prepare). In tenths. */
const AMOUNT_SLACK_TENTHS = BigInt(11)

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * How far the price may be from the remembered one, by the memory's age:
 * within a day 1.5×, within a week 2×, older 4×. With no memory, the fixed
 * range alone.
 */
export function allowedFactor(ageMs: number): number {
  if (ageMs <= DAY_MS) return 1.5
  if (ageMs <= 7 * DAY_MS) return 2
  return 4
}

export type PriceMemory = { usd: number; at: number }

type Store = Pick<Storage, 'getItem' | 'setItem'>

const MEMORY_KEY = 'quilltip-price-memory:'

function storage(): Store | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function plausible(usd: unknown): usd is number {
  return (
    typeof usd === 'number' &&
    Number.isFinite(usd) &&
    usd >= PRICE_MIN_USD &&
    usd <= PRICE_MAX_USD
  )
}

/**
 * The price this reader's browser holds, keyed by the reader's address: the
 * address the device key store holds keys for, so a server that names
 * another reader finds no key to sign with either.
 */
export function readPriceMemory(
  readerAddress: string,
  store: Store | null = storage()
): PriceMemory | null {
  try {
    const raw = store?.getItem(MEMORY_KEY + readerAddress)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PriceMemory>
    return plausible(parsed.usd) &&
      typeof parsed.at === 'number' &&
      Number.isFinite(parsed.at)
      ? { usd: parsed.usd, at: parsed.at }
      : null
  } catch {
    return null
  }
}

/** Whether `memory` still holds at `now`: for a day from when it was set. */
function holds(memory: PriceMemory, now: number): boolean {
  const age = now - memory.at
  return age >= 0 && age < DAY_MS
}

/** The most one note moves the memory, whatever its age. */
const NOTE_MOVE_MAX = 1.5

/**
 * Remembers a price for this reader. A memory holds its value and its time
 * for a day: a note inside that day changes nothing. After the day, the
 * memory moves toward `usd` by at most NOTE_MOVE_MAX, so the server's
 * answers move it at most 1.5× a day. A price outside the fixed range never
 * moves it. A memory dated after `now` (this device's clock moved back) is
 * dated now, so it ends a day from now and never holds for ever.
 */
export function notePrice(
  readerAddress: string,
  usd: number,
  now: number,
  store: Store | null = storage()
): void {
  const memory = readPriceMemory(readerAddress, store)
  const write = (value: PriceMemory) => {
    try {
      store?.setItem(MEMORY_KEY + readerAddress, JSON.stringify(value))
    } catch {
      // Storage refused: the fixed range still holds.
    }
  }
  if (memory && memory.at > now) return write({ usd: memory.usd, at: now })
  if (memory && holds(memory, now)) return
  if (!plausible(usd)) return
  const next = memory
    ? Math.min(
        memory.usd * NOTE_MOVE_MAX,
        Math.max(memory.usd / NOTE_MOVE_MAX, usd)
      )
    : usd
  write({ usd: next, at: now })
}

/**
 * Whether a tip pressed now at the loaded price `usd` would meet the
 * price checks of `signingBounds`, from the same inputs, and until when.
 * Null when it would be signed. While a plausible price is refused against
 * a memory that holds: the end of the memory's day. Otherwise no end is
 * known here (Infinity): an implausible price, or a memory past its day
 * (a new note moves it; the engine notes again when the day ends).
 */
export function pricePausedUntil(
  usd: number,
  memory: PriceMemory | null,
  now: number
): number | null {
  if (!priceRefusal(usd, memory, now)) return null
  return memory && plausible(usd) && holds(memory, now)
    ? memory.at + DAY_MS
    : Number.POSITIVE_INFINITY
}

/** When `memory` stops holding, so a note may move it. */
export function priceMemoryEnds(memory: PriceMemory): number {
  return memory.at + DAY_MS
}

/** Why `usd` is refused, or null when it may be signed at. */
export function priceRefusal(
  usd: number,
  memory: PriceMemory | null,
  now: number
): 'price_out_of_bounds' | null {
  if (!plausible(usd)) return 'price_out_of_bounds'
  if (!memory) return null
  const factor = allowedFactor(Math.max(0, now - memory.at))
  const ratio = usd > memory.usd ? usd / memory.usd : memory.usd / usd
  return ratio > factor ? 'price_out_of_bounds' : null
}

export type SessionPrices = {
  prices: { token: string; usd: number }[]
  tokens: { token: string; contractId: string }[]
}

/**
 * The session's price for the token this build names, or why there is
 * none to sign at: no token configured, or the session lists the price of
 * another token only.
 */
export function priceForBuildToken(
  session: SessionPrices,
  tokenContractId: string | undefined
): { usd: number; contractId: string } | { refused: 'wrong_token' } {
  if (!tokenContractId) return { refused: 'wrong_token' }
  const token = session.tokens.find((t) => t.contractId === tokenContractId)
  const price = token && session.prices.find((p) => p.token === token.token)
  return price
    ? { usd: price.usd, contractId: tokenContractId }
    : { refused: 'wrong_token' }
}

/** The most a prepared tip of `cents` may name, at the checked price. */
export function maxAmountFor(cents: Cents, priceUsd: number): bigint {
  const estimate = centsToBaseUnits(cents, priceUsd)
  return (estimate * AMOUNT_SLACK_TENTHS) / BigInt(10)
}

/** The least a prepared tip of `cents` may name, at the checked price: the
 * same slack the other way, so the price at the prepare is within 1.1
 * times the press's price in both directions. */
export function minAmountFor(cents: Cents, priceUsd: number): bigint {
  const estimate = centsToBaseUnits(cents, priceUsd)
  return (estimate * BigInt(10)) / AMOUNT_SLACK_TENTHS
}

export type SignRefusal = 'price_out_of_bounds' | 'wrong_token' | 'wrong_writer'

/** For the report only; the reader sees the refusal's shared words. */
export const SIGN_REFUSAL_MESSAGES: Record<SignRefusal, string> = {
  price_out_of_bounds: 'The price to sign at failed this browser’s check.',
  wrong_token: 'The price is for another token than this build’s Tab token.',
  wrong_writer: 'The tip names no writer this page was rendered with.',
}

export type SigningFacts = {
  /** The price the press checked, and the token it belongs to. */
  priceUsd?: number
  priceToken?: string
  /** The payout address the article page was rendered with. */
  payTo?: string
}

/**
 * Before the prepare: whether this entry may be signed at all, and the
 * bounds `signTabTip` applies to the prepared tip. Facts missing from an
 * entry (one saved by an earlier build) refuse: nothing unchecked is
 * signed.
 */
export function signingBounds(
  entry: SigningFacts & { amountCents: Cents },
  build: { tokenContractId: string | undefined },
  memory: PriceMemory | null,
  now: number
):
  | { refused: SignRefusal }
  | { maxAmount: bigint; minAmount: bigint; writer: string } {
  if (!build.tokenContractId || entry.priceToken !== build.tokenContractId)
    return { refused: 'wrong_token' }
  if (entry.priceUsd === undefined) return { refused: 'price_out_of_bounds' }
  const price = priceRefusal(entry.priceUsd, memory, now)
  if (price) return { refused: price }
  if (!entry.payTo) return { refused: 'wrong_writer' }
  return {
    maxAmount: maxAmountFor(entry.amountCents, entry.priceUsd),
    minAmount: minAmountFor(entry.amountCents, entry.priceUsd),
    writer: entry.payTo,
  }
}
