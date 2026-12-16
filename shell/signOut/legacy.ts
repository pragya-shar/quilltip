/**
 * Sign-out from a legacy page (the account menus in components/layout),
 * through the shell's one path (`signOutHere`): the actions before sign-out,
 * the bounded wait for the server, the local erase past it, and the
 * packages' cleanups. Loaded only when a sign-out starts, so the cleanups'
 * code stays out of the legacy pages' first load. The caller moves next,
 * with a full page load.
 */
import { signOutEverywhere, type SignOutOutcome } from './session'

export function signOutFromLegacyPage(
  signOut: () => Promise<void>,
  userId: string | null
): Promise<SignOutOutcome> {
  return signOutEverywhere(signOut, userId)
}
