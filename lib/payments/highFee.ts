/**
 * The words for a network fee far above normal: the wallet is not asked,
 * and nothing is sent. One place for every caller, so each says the same.
 * No imports: it loads with the code that pays, never in a first load.
 */

/** The title, where a place shows a title and a detail. */
export const HIGH_FEE_TITLE = 'The network fee is far above normal'

/** The network, where a place has no name of its own for it. */
const NETWORK = 'Stellar testnet'

/**
 * A fee in stroops as the reader reads it: at most two decimals, rounded
 * up, no trailing zeros ("7.52 XLM", "33.5 XLM", "1.01 XLM").
 */
export function feeAmount(stroops: string): string {
  // Hundredths of an XLM, rounded up: 1 XLM is 10,000,000 stroops.
  const fee = BigInt(stroops)
  const hundredths = (fee + BigInt(99_999)) / BigInt(100_000)
  const whole = (hundredths / BigInt(100))
    .toString()
    .replace(/\B(?=(\d{3})+$)/g, ',')
  const cents = (hundredths % BigInt(100))
    .toString()
    .padStart(2, '0')
    .replace(/0+$/, '')
  return `${whole}${cents ? `.${cents}` : ''} XLM`
}

/** The one sentence: `what` is "this tip", "this request" and so on. */
export function highFeeWords(
  what: string,
  stroops: string,
  network: string = NETWORK
): string {
  return `The ${network} fee for ${what} is ${feeAmount(stroops)} right now, far above normal. Nothing was sent. Try again later.`
}

/** The detail under `HIGH_FEE_TITLE`: the title says "far above normal". */
export function highFeeDetail(
  what: string,
  stroops: string,
  network: string = NETWORK
): string {
  return `The ${network} fee for ${what} is ${feeAmount(stroops)} right now. Nothing was sent. Try again later.`
}

/**
 * Taking money out goes on at any fee, so the review says it and the reader
 * decides. `what`: "for this withdrawal", "to start this withdrawal" and so
 * on. `wait`: what stays as it is if the reader waits.
 */
export function highFeeChoice(
  what: string,
  stroops: string,
  wait: string
): string {
  return `The ${NETWORK} fee ${what} is ${feeAmount(stroops)} right now, far above normal. ${wait}`
}

/**
 * Turning off quick tips for a device when the network fee is far above
 * normal: Quilltip has already turned the key off, the network has not.
 * `this`: only where the page knows that this browser holds the key.
 */
export function keyOffFeeWords(
  stroops: string,
  device: 'this' | 'that' = 'this'
): string {
  return `Quick tips are off for ${device} device in Quilltip. ${NETWORK} has not recorded it yet, because the fee is ${feeAmount(stroops)} right now, far above normal. Try again later.`
}
