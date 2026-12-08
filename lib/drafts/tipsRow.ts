/**
 * The Publish sheet's Tips row, before publishing: one rule for every
 * writer. A promise about money is true in every configuration the code
 * allows, so the share ("You keep 97.5% of every tip.") is said only where
 * this person can turn tips on, on this deployment. "Not available right
 * now" wins over any share line. Pure: no React, no network.
 */
import type { PasskeyStage } from './passkeyTips'
import {
  SIGNED_OUT_TIPS,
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
}

/** The row's words; null while something it needs has not answered. */
export function tipsRowWords(input: TipsRowInput): string | null {
  const keep = `You keep ${WRITER_SHARE} of every tip.`
  // Signed out, the person is not known: the share is said only where the
  // sheet leads with the passkey and a passkey writer can turn tips on.
  if (input.signedOut)
    return input.passkeyOffer === true && input.passkeyTurnOnTips === true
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
  // On, being checked or held: as for every writer, with no address step.
  if (registration && registration.state !== 'not_registered')
    return tipsBeforePublishing(registration, true)
  if (input.passkeyTurnOnTips === undefined) return null
  return input.passkeyTurnOnTips
    ? `Off until you turn them on, right after publishing. ${keep}`
    : PASSKEY_TIPS_NOT_YET
}
