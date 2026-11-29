/**
 * Sign-out from a legacy page (the account menus in components/layout),
 * through the shell's one path (`signOutHere`): the actions before sign-out,
 * the bounded wait for the server, the local erase past it, and the
 * packages' cleanups. Loaded only when a sign-out starts, so the cleanups'
 * code stays out of the legacy pages' first load. The caller moves next,
 * with a full page load.
 */
import { clearIntent } from '@/lib/auth/intent'
import { signInSession } from '@/lib/auth/session'
import { browserStorage } from '@/lib/wallet/remembered-wallet'
import { signOutHere, type SignOutOutcome } from './session'
import { noteSignedOutThisDevice } from './thisDevice'

export async function signOutFromLegacyPage(
  signOut: () => Promise<void>,
  userId: string | null
): Promise<SignOutOutcome> {
  // Nothing the person was about to do waits for the next person.
  signInSession.settle()
  clearIntent()
  const outcome = await signOutHere(signOut, browserStorage(), { userId })
  if (outcome === 'this-device') noteSignedOutThisDevice()
  return outcome
}
