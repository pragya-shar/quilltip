/**
 * What the server says of a reader's other tips in its answer to a prepare
 * (`pressResponse`, convex/lib/chain/tabLedger.ts), for a stand-in server in
 * whose cases there is no other one: nobody else changed the number, and no
 * other tip is open. Each press changes the number once. Asked again, or under
 * a new id, it brings back the step it made.
 */
const TEXT = 'b'.repeat(16)
const steps = new Map<string, { from: string; to: string }>()
let count = 0

/** The number now, as a refusal says it (`tipRevision`). */
export const numberNow = () => `${TEXT}:${count}`

export function noOtherTips(press: { requestId: string; pressId?: string }) {
  const key = press.pressId ?? press.requestId
  const made = steps.get(key)
  const from = numberNow()
  if (!made) count += 1
  const revision = made ?? { from, to: numberNow() }
  steps.set(key, revision)
  return { revision, otherChangeAgoMs: null, otherOpen: [] }
}
