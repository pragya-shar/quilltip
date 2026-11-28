/**
 * Publishing waits for the account to hold the writer's latest words, for
 * a while: if they are not saved within `waitMs` (offline, a slow
 * account), nothing is published and the sheet says so. And a publish
 * never happens after the writer has left the sheet: it is checked right
 * before the account is asked, and it is not asked while the client is
 * offline (it would hold the call and send it on reconnecting, when the
 * writer may be gone). No React here; `hooks/write/usePublish`
 * binds it to the sheet.
 */
import type { Timers } from './session'

/** How long Publish waits for the latest words to be saved. */
export const PUBLISH_WAIT_MS = 10_000

export type SavingDraft = {
  saveNow(): Promise<void>
  settled(): Promise<void>
  readonly serverId: string | null
  readonly record: { baseUpdatedAt: number | null }
  readonly status: { kind: string }
}

export type PublishOutcome<T> =
  | { kind: 'published'; result: T }
  /** The account does not hold the latest words yet: nothing published. */
  | { kind: 'not-saved' }
  /** The writer left the sheet: nothing published. */
  | { kind: 'left' }
  /** The client is offline: nothing published. */
  | { kind: 'offline' }

const realTimers: Timers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export async function publishWhenSaved<T>(input: {
  session: SavingDraft
  /** Asks the account to publish the draft as saved at `base`. */
  publish: (id: string, base: number) => Promise<T>
  /** False once the writer has left the sheet. */
  stillOpen: () => boolean
  /** Whether the client can reach the account now. */
  online?: () => boolean
  waitMs?: number
  timers?: Timers
}): Promise<PublishOutcome<T>> {
  const { session } = input
  const timers = input.timers ?? realTimers
  let timer: unknown = null
  const waited = await Promise.race([
    session
      .saveNow()
      .then(() => session.settled())
      .then(() => 'saved' as const),
    new Promise<'late'>((resolve) => {
      timer = timers.setTimeout(
        () => resolve('late'),
        input.waitMs ?? PUBLISH_WAIT_MS
      )
    }),
  ])
  timers.clearTimeout(timer)
  if (!input.stillOpen()) return { kind: 'left' }
  const id = session.serverId
  const base = session.record.baseUpdatedAt
  if (
    waited === 'late' ||
    !id ||
    base === null ||
    session.status.kind !== 'saved'
  )
    return { kind: 'not-saved' }
  if (input.online && !input.online()) return { kind: 'offline' }
  return { kind: 'published', result: await input.publish(id, base) }
}
