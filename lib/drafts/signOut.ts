/**
 * What signing out does to drafts on this device: records the account
 * fully holds go (the next person on this browser does not inherit them);
 * records with words the account lacks stay, kept by owner and shown only
 * to that writer after they sign in again. Browser only, loaded on demand.
 */
import { safeLocalStorage } from './deviceStore'
import { clearSyncedRecords, unsyncedRecordsOf } from './maintenance'
import { deviceStore } from './openStore'

export async function clearOnSignOut(): Promise<number> {
  return clearSyncedRecords(await deviceStore(), safeLocalStorage())
}

/**
 * The warning before sign-out, when this device holds words the leaving
 * writer's account lacks. For the shell's sign-out warning when it offers
 * one; until then nothing calls it.
 */
export async function unsavedWordsWarning(
  userId: string
): Promise<string | null> {
  const waiting = await unsyncedRecordsOf(
    await deviceStore(),
    userId,
    safeLocalStorage()
  )
  return waiting.length ? 'You have words not yet saved to your account.' : null
}
