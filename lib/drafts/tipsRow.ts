/**
 * The Publish sheet's Tips row, before publishing: one rule for every
 * writer. A promise about money is true in every configuration the code
 * allows, so the share ("You keep 97.5% of every tip.") is said only where
 * this person can turn tips on, on this deployment. "Not available right
 * now" wins over any share line. On the passkey path the share is said with
 * the network it is on ("Stellar testnet. No cash value."), as the wallet's
 * tips step says it. Pure: no React, no network.
 */
import type { PasskeyAvailability, PasskeyStage } from './passkeyTips'
import {
  SIGNED_OUT_TIPS,
  TESTNET_FOOT,
  TIPS_NOT_HERE,
  tipsBeforePublishing,
  type RegistrationState,
} from './tipsRegistrar'
import { WRITER_SHARE } from './writerShare'

/** A passkey writer, where tips cannot be turned on with a passkey here. */
export const PASSKEY_TIPS_NOT_YET = 'Not on for passkey accounts yet'

export type TipsRowInput = {
  signedOut: boolean
  /** Signed out: the sheet leads with the passkey (its switch answered
   * open here); undefined while unanswered. */
  passkeyOffer: boolean | undefined
  /** The signed-in writer's passkey stage; undefined while unanswered. */
  passkey: PasskeyStage | undefined
  /** The article's registration state; undefined while unanswered. */
  registration: RegistrationState | null | undefined
  /** The writer's receiving address is confirmed; undefined while unanswered. */
  addressConfirmed: boolean | undefined
  /** Tips can be turned on with a passkey on this deployment; undefined
   * while unanswered. */
  passkeyTurnOnTips: boolean | undefined
  /** This page cannot sign for a passkey account: the build names no
   * verifier, or one other than the account's own (fails closed);
   * undefined while unanswered. */
  passkeyClosed: boolean | undefined
}

/** The row's words; null while something it needs has not answered. */
export function tipsRowWords(input: TipsRowInput): string | null {
  const keep = `You keep ${WRITER_SHARE} of every tip. ${TESTNET_FOOT}`
  // Signed out, the person is not known: the share is said only where the
  // sheet leads with the passkey and a passkey writer can turn tips on.
  if (input.signedOut)
    return input.passkeyOffer === true &&
      input.passkeyTurnOnTips === true &&
      input.passkeyClosed === false
      ? keep
      : SIGNED_OUT_TIPS
  if (input.passkey === undefined) return null
  const passkeyWriter =
    input.passkey === 'setting-up' ||
    input.passkey === 'ready' ||
    input.passkey === 'failed'
  if (!passkeyWriter)
    return tipsBeforePublishing(input.registration, input.addressConfirmed)
  const registration = input.registration
  if (registration === undefined) return null
  if (registration?.state === 'unavailable') return TIPS_NOT_HERE
  // On, being checked or held: as for every writer, with no address step,
  // and the network beside the share.
  if (registration && registration.state !== 'not_registered') {
    const words = tipsBeforePublishing(registration, true)
    return words?.includes(WRITER_SHARE) ? `${words} ${TESTNET_FOOT}` : words
  }
  // Nothing can be signed here: not available, with no share.
  if (input.passkeyClosed) return TIPS_NOT_HERE
  if (
    input.passkeyTurnOnTips === undefined ||
    input.passkeyClosed === undefined
  )
    return null
  return input.passkeyTurnOnTips
    ? `Off until you turn them on, right after publishing. ${keep}`
    : PASSKEY_TIPS_NOT_YET
}

const PASSKEY_WRITER: readonly (PasskeyStage | undefined)[] = [
  'setting-up',
  'ready',
  'failed',
]

/**
 * Whether the empty desk says the share ("You keep 97.5% of every tip."):
 * only where this person can turn tips on with a passkey here, by the
 * same rule as the Tips row. Signed out: passkeys can be made in this
 * browser and on this deployment, and passkey writers can turn tips on.
 * Signed in: a passkey writer where tips can be turned on. A writer with
 * another account reads the share on the Publish sheet, for the article.
 */
export function deskSaysShare(input: {
  signedOut: boolean
  /** This browser can make passkeys. */
  passkeysHere: boolean
  passkey: PasskeyStage | undefined
  availability: PasskeyAvailability | undefined
  passkeyClosed: boolean | undefined
}): boolean {
  if (!input.availability?.turnOnTips || input.passkeyClosed !== false)
    return false
  if (input.signedOut)
    return input.passkeysHere && input.availability.registration
  return PASSKEY_WRITER.includes(input.passkey)
}
