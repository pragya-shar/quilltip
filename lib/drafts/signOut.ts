/**
 * What signing out does to drafts on this device: records the account
 * fully holds go (the next person on this browser does not inherit them);
 * records with words the account lacks stay, kept by owner and shown only
 * to that writer after they sign in again. Browser only, loaded on demand.
 */
import { safeLocalStorage } from './deviceStore'
import { clearSyncedRecords, unsyncedRecordsOf } from './maintenance'
import { currentWriter } from './currentWriter'
import { deviceStore } from './openStore'

export async function clearOnSignOut(): Promise<number> {
  return clearSyncedRecords(await deviceStore(), safeLocalStorage())
}

/**
 * The warning before sign-out, when this device holds words the leaving
 * writer's account lacks: one sentence, or null. They stay on this device,
 * kept for that writer, and the sentence says so.
 */
export async function unsavedWordsWarning(
  userId: string
): Promise<string | null> {
  const waiting = await unsyncedRecordsOf(
    await deviceStore(),
    userId,
    safeLocalStorage()
  )
  return unsavedWordsSentence(waiting.length)
}

/** The sentence for `count` drafts with words not yet in the account. */
export function unsavedWordsSentence(count: number): string | null {
  if (count === 0) return null
  return count === 1
    ? 'One draft has words saved only on this device, not yet in your account. It stays here, and you see it when you sign in again.'
    : `${count} drafts have words saved only on this device, not yet in your account. They stay here, and you see them when you sign in again.`
}

/** The shell's sign-out warning (shell/signOut/write.ts): for the writer
 * signed in now, as Write last saw them; nothing when Write never did. */
export async function signOutWarning(): Promise<string | null> {
  const userId = currentWriter()
  return userId ? unsavedWordsWarning(userId) : null
}
