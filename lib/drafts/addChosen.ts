import type { NotAdded } from './notAdded'
import { sameDraft, type DraftRecord } from './record'
import { DraftSession, type SessionOptions } from './session'

/**
 * Adds the drafts written signed out that the writer chose on the desk to
 * their account, each as the desk showed it (`listed`). One whose words
 * have changed since, in another tab, or that is gone, stays as it is: the
 * press was not for what it says now. Returns those.
 */
export async function addChosen(
  options: SessionOptions,
  listed: readonly DraftRecord[]
): Promise<NotAdded[]> {
  const missed: NotAdded[] = []
  for (const draft of listed) {
    const session = await DraftSession.open(options, {
      kind: 'local',
      localId: draft.localId,
    })
    const here = session.record.rev > 0
    if (here && sameDraft(session.record, draft)) {
      await session.addToAccount()
      await session.settled()
    } else {
      missed.push({
        title: draft.title.trim() || 'Untitled',
        why: here ? 'changed' : 'gone',
      })
    }
    await session.close()
  }
  return missed
}
