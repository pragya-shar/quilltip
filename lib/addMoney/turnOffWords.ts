/**
 * What the turn off sheet says. Quilltip's own stop comes first and is
 * free; the wallet's record on the network comes after it, or not yet. A
 * sentence here says quick tips are off only for a stop that succeeded.
 */
import { keyOffFeeWords } from '@/lib/payments/highFee'
import type { StepFailure } from './services'

/** The device the sheet was opened for: this one, or another (a lost
 * phone), as the sheet's heading names it. */
export type WhichDevice = 'this' | 'that'

const ACCEPTS_NO_MORE = 'Quilltip stops accepting tips from it at once.'
export const TURN_OFF_BODY = `${ACCEPTS_NO_MORE} Then your wallet confirms it on Stellar testnet with one approval; no money moves. Tips already sent still settle.`
/** While there is no request the wallet could be asked for. */
export const TURN_OFF_BODY_ALONE = `${ACCEPTS_NO_MORE} Stellar testnet cannot record it right now. Tips already sent still settle.`

const STILL_EXISTS =
  'Until your wallet confirms, the approval still exists on Stellar testnet with what is left of its limit'
export const TURN_OFF_GAP = `${STILL_EXISTS}, so finish confirming when you can.`
/** While nobody can finish it. */
export const TURN_OFF_GAP_ALONE = `${STILL_EXISTS}.`

/** The network fee's row, before the fee is known, and without one. */
export const FEE_CHECKING = 'Checking'
export const FEE_TOO_HIGH = 'Too high right now'
export const FEE_NOT_KNOWN = 'Not known right now'

/** Quilltip could not be told; the wallet alone can turn it off. */
export const TURN_OFF_NOT_STOPPED = `Quilltip could not turn it off right now. Confirm in your wallet to turn it off on Stellar testnet. ${TURN_OFF_GAP}`

const offInQuilltip = (device: WhichDevice) =>
  `Quick tips are off for ${device} device in Quilltip.`

/** Stellar testnet is asked whether it is off there, after a request that
 * did not turn it off as far as the page saw. `stopped`: Quilltip has taken
 * the stop, so the first sentence is known to be true. */
export const turnOffChecking = (device: WhichDevice, stopped: boolean) =>
  `${stopped ? `${offInQuilltip(device)} ` : ''}Checking whether Stellar testnet has recorded it.`

/** The same once it takes long. */
export const turnOffStillChecking = (device: WhichDevice, stopped: boolean) =>
  `${stopped ? `${offInQuilltip(device)} ` : ''}Still checking whether Stellar testnet has recorded it. It is taking longer than usual. You can wait, or close this. If it is not recorded, you can finish it in Balance.`

/** Of a request that turned nothing off, and no longer can. */
export const TURN_OFF_REFUSED = 'This did not go through.'
export const TURN_OFF_TIMED_OUT = 'This timed out.'

/** Off in Quilltip; the wallet can record it. */
export const turnOffUnconfirmed = (device: WhichDevice) =>
  `${offInQuilltip(device)} Your wallet has not confirmed it on Stellar testnet, so it is not recorded there yet. ${TURN_OFF_GAP}`

/** Off in Quilltip, and why the wallet cannot be asked to record it. The
 * request's own words are not used: they end with "Nothing was sent". */
export function turnOffNotRecorded(
  device: WhichDevice,
  why: StepFailure
): string {
  if (why.kind === 'fee-too-high') return keyOffFeeWords(why.feeStroops, device)
  const unreached =
    why.kind === 'offline' || (why.kind === 'refused' && why.unreached)
  return `${offInQuilltip(device)} Stellar testnet has not recorded it yet${unreached ? ', because Quilltip could not reach it' : ''}. Try again later.`
}

/** Not off anywhere. `answered`: Quilltip refused the stop. Without its
 * answer the stop may have worked. */
export const turnOffStillOn = (device: WhichDevice, answered: boolean) =>
  answered
    ? `Quick tips are still on for ${device} device. Quilltip could not turn them off right now, and Stellar testnet has not recorded it either.`
    : `Quilltip got no answer, so quick tips may still be on for ${device} device. Try again.`

export const turnOffSigningLine = (device: WhichDevice, network: string) =>
  `Approve in your wallet. It asks you to record on ${network} that quick tips are off for ${device} device. It sends no money.`

export const turnedOff = (device: WhichDevice) =>
  `Quick tips are off for ${device} device.`
