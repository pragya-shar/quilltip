import type { RegistrationState } from './tipsRegistrar'

/** A published article's tips, as the desk's row carries them
 * (`write.deskPublished`): `publishing.registrationState` without the
 * details the desk does not show. */
export type DeskTips =
  | { state: 'unavailable' }
  | { state: 'not_registered' }
  | { state: 'pending' }
  | { state: 'held_for_review' }
  | { state: 'registered'; payoutOutdated: boolean }

/**
 * A published article's tips, as its row on the desk says it. Nothing
 * while it is not known, and nothing where this deployment has no tips (no
 * promise of a step that cannot be taken). No count: the account keeps
 * none per article yet.
 */
export function deskTipsWords(
  state: DeskTips | RegistrationState | null | undefined
): string | null {
  switch (state?.state) {
    case 'registered':
      return state.payoutOutdated ? 'Tips paused' : 'Tips on'
    case 'pending':
      return 'Turning tips on'
    case 'held_for_review':
      return 'Tips being checked'
    case 'not_registered':
      return 'Tips not on yet'
    default:
      return null
  }
}
