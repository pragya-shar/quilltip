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

/** How long Publish waits for the account's copy after a refusal whose
 * only cause may be the account's time. */
export const HEAR_ROW_MS = 3_000

type HearingDraft = {
  readonly record: {
    baseUpdatedAt: number | null
    baseFingerprint: string | null
  }
  subscribe(listener: () => void): () => void
}

/**
 * After a publish refused as changed at `updatedAt`: the time to ask again
 * at, once the draft has heard the account's copy at that time and that
 * copy holds exactly the words the writer saw (`seen`, their fingerprint).
 * A change that was not to the words (a mint, a tip) passes; other words
 * (another device's) never do: null, and the refusal stands. Null too when
 * the copy is not heard within `HEAR_ROW_MS`, or the refusal gave no time.
 */
export function retryBase(
  draft: HearingDraft,
  updatedAt: number | undefined,
  seen: string | null,
  timers: Timers = realTimers,
  waitMs = HEAR_ROW_MS
): Promise<number | null> {
  if (updatedAt === undefined || seen === null) return Promise.resolve(null)
  return new Promise((resolve) => {
    let finished = false
    let timer: unknown = null
    let stop: () => void = () => {}
    const done = (value: number | null) => {
      if (finished) return
      finished = true
      timers.clearTimeout(timer)
      stop()
      resolve(value)
    }
    const check = () => {
      const { baseUpdatedAt, baseFingerprint } = draft.record
      if (baseUpdatedAt === null || baseUpdatedAt < updatedAt) return
      // The account's copy at this time or later: published only if it
      // holds the words the writer saw.
      done(baseFingerprint === seen ? baseUpdatedAt : null)
    }
    timer = timers.setTimeout(() => done(null), waitMs)
    stop = draft.subscribe(check)
    // A subscription that called the listener at once may have finished
    // before `stop` was assigned: end it now.
    if (finished) stop()
    else check()
  })
}
