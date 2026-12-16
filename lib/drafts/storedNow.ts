import type { DraftSession } from './session'

/** What the check reads of a draft session. */
export type StoredNowSession = Pick<
  DraftSession,
  'flushDevice' | 'status' | 'needsLeaveGuard'
>

/**
 * Whether the open draft's latest words are stored now, on this device or
 * in the account: the check behind "Your draft is saved." on a notice that
 * asks for a reload (shell/draftSafety, SheetLoadBoundary). It stores what
 * is waiting first. A store that does not answer leaves this pending, and
 * draftSaved() then answers false after its wait.
 */
export async function draftStoredNow(
  session: StoredNowSession
): Promise<boolean> {
  await session.flushDevice()
  // Words the device does not hold and the account lacks.
  if (session.needsLeaveGuard) return false
  const status = session.status
  switch (status.kind) {
    case 'saved':
    case 'device':
    case 'unsent':
    case 'saving':
      return true
    case 'device-only':
      // A held draft keeps its original apart: its typed words are not
      // promised to the next page.
      return status.reason !== 'held'
    default:
      return false
  }
}
