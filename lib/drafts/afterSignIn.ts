/**
 * After a sign-in in this browser: drafts written here while signed out are
 * offered, never moved (the browser may be shared). The step only says
 * so; the move happens on the desk, on the writer's tap ("Add to your
 * account"). Shaped as a step of the sign-in package's after-sign-in
 * registry (`{ name, timeoutMs, run }`), which registers it once that
 * registry is in this tree.
 */
import { deviceStore } from './openStore'
import { unownedAccountCopy, type DraftRecord } from './record'

/** The sentence for drafts written here signed out, or null. An earlier
 * editor's backup waiting for its writer is not one of them. */
export function draftsOnDeviceSentence(
  records: readonly DraftRecord[]
): string | null {
  const count = records.filter(
    (r) =>
      r.ownerId === null &&
      r.awaitsOwner === undefined &&
      !unownedAccountCopy(r) &&
      r.rev > 0
  ).length
  if (!count) return null
  return count === 1
    ? 'You have a draft on this device. Add it to your account from Write.'
    : `You have ${count} drafts on this device. Add them to your account from Write.`
}

export const draftsOnDeviceStep = {
  name: 'drafts on this device',
  timeoutMs: 1_500,
  async run(): Promise<string | null> {
    return draftsOnDeviceSentence(await (await deviceStore()).list())
  },
}
