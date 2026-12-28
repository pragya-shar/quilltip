import type { MyPasskeys, BackupAnswer } from '@/lib/passkey/backupAnswers'

/**
 * What the sheet itself knows: where the person is, the prompt that is open
 * and the last answer. The open change is the server's (`MyPasskeys.now`), so
 * a second tab and a sheet opened again show the same one.
 *
 * Each prompt has a press of its own: a phone's browser opens a passkey
 * prompt only inside a press.
 */

/** One press, one prompt. */
export type PromptStep =
  | 'confirm'
  | 'create'
  | 'check'
  | 'approve'
  | 'test'
  | 'remove'

/** What was asked for ahead of a prompt. */
export type Ready =
  /** The prompt can be opened until then, by this page's clock. `step`: the
   * step of a removal it is for, where the account changed meanwhile. */
  | { until: number; step?: BackupAnswer }
  /** The server says no. Null: an answer this page does not know. */
  | { answer: BackupAnswer | null }

/** What is read: how the account stands, how its open removal goes on, or
 * what removing a passkey takes. */
export type Look = 'account' | 'open' | { lost: string }

export type PressEnd =
  /** The prompt is done, and another one follows. */
  | { end: 'next' }
  /** What the prompt needs had run out. None was opened. */
  | { end: 'stale' }
  /** The server's answer; null: one this page does not know. */
  | { end: 'answered'; answer: BackupAnswer | null }
  /** The person closed the prompt. Nothing was sent. */
  | { end: 'cancelled' }
  /** The password manager holds a passkey of this account already. */
  | { end: 'held' }
  /** No answer came: it may or may not have arrived. */
  | { end: 'silent' }

export type Place =
  | 'home'
  | 'confirm'
  | 'create'
  | 'check'
  | 'approve'
  | 'test'
  | 'review'

/** `held` and `unclear` are this page's own. */
export type Said = BackupAnswer | { kind: 'held' } | { kind: 'unclear' }

export type Flow = {
  place: Place
  /** The prompt that is open, or the read that runs. */
  busy: PromptStep | 'look' | null
  /** The prompt that can be opened, and until when. */
  held: { step: PromptStep; until: number } | null
  /** How far a new passkey came: it exists, so going back and in again goes
   * on with it, and makes no second one. */
  made: 'check' | 'approve' | null
  /** The passkey the person asked to remove. */
  lost: string | null
  note: 'cancelled' | 'other' | 'works' | null
  /** The answer to the last press or read here, until the server's own word
   * changes. */
  said: Said | null
  /** The passkeys counted when this began; null before the first read. */
  had: number | null
  /** An open change was seen here, so its end is said here too. */
  sawOpen: boolean
  /** The server's word when it was last read (`nowKey`). */
  read: string | null
}

/** Where a button leads. */
export type Goal = 'home' | 'create' | 'test'

export type FlowEvent =
  | { type: 'read'; passkeys: MyPasskeys }
  | { type: 'go'; to: Goal; passkeys: MyPasskeys }
  | { type: 'look'; at: Look }
  /** `none`: the account was read and nothing is open. */
  | { type: 'looked'; answer: BackupAnswer | 'none' | null; until?: number }
  | { type: 'ready'; step: PromptStep; result: Ready }
  /** What was held ran out. */
  | { type: 'lapsed' }
  | { type: 'press'; step: PromptStep }
  | { type: 'end'; step: PromptStep; result: PressEnd }

export const FLOW_START: Flow = {
  place: 'home',
  busy: null,
  held: null,
  made: null,
  lost: null,
  note: null,
  said: null,
  had: null,
  sawOpen: false,
  read: null,
}

export const nowKey = (p: MyPasskeys) =>
  JSON.stringify([p.now, p.passkeys.length])

/** A change that has begun: it is shown whatever the person was doing. A plan
 * with no step done has changed nothing. */
export const isOpen = (a: BackupAnswer | null): boolean =>
  a?.kind === 'waiting' ||
  a?.kind === 'unfinished_removal' ||
  (a?.kind === 'next_step' && a.doneCount > 0)

/** The account is closed, and the live read cannot say more: only a read of
 * the network can. */
export const isUnread = (
  a: BackupAnswer | null
): a is Extract<BackupAnswer, { kind: 'unfinished_removal' }> =>
  a?.kind === 'unfinished_removal' &&
  a.variant === 'chain_unreadable' &&
  a.mode === 'act'

const AFTER = {
  confirm: 'create',
  create: 'check',
  check: 'approve',
} as const satisfies Partial<Record<PromptStep, Place & PromptStep>>
const after = (step: PromptStep) =>
  step in AFTER ? AFTER[step as keyof typeof AFTER] : null

/** An answer the server's newer word (`p`) does not end: the account is only
 * known to be closed still, or a removal's end is what the list now shows. */
function agrees(said: Said | null, { now, passkeys }: MyPasskeys): boolean {
  if (isUnread(now))
    return said?.kind === 'unfinished_removal'
      ? said.mode === 'act' && said.cause === now.cause
      : said?.kind === 'next_step' &&
          said.doneCount > 0 &&
          now.cause === 'removal'
  return (
    now === null &&
    passkeys.length === 1 &&
    said?.kind === 'done' &&
    said.action === 'remove'
  )
}

/** A new passkey that was saved and used is not made again because its
 * approval did not go through. */
const isMade = (step: PromptStep, a: BackupAnswer | null): boolean =>
  a?.kind === 'retry_later' || a?.kind === 'retry_now'
    ? step === 'approve' || (step === 'check' && a.kind === 'retry_later')
    : false

export function flowNext(flow: Flow, event: FlowEvent): Flow {
  switch (event.type) {
    case 'read': {
      const read = nowKey(event.passkeys)
      if (read === flow.read) return flow
      return {
        ...flow,
        read,
        had: flow.had ?? event.passkeys.passkeys.length,
        sawOpen: flow.sawOpen || isOpen(event.passkeys.now),
        // An earlier answer never outlives the server's newer word, except
        // where the two agree.
        said: agrees(flow.said, event.passkeys) ? flow.said : null,
      }
    }
    case 'go':
      return {
        ...flow,
        place: event.to === 'create' ? (flow.made ?? 'create') : event.to,
        busy: null,
        held: null,
        note: null,
        said: null,
        had: event.passkeys.passkeys.length,
        sawOpen: isOpen(event.passkeys.now),
      }
    case 'look':
      if (flow.busy) return flow
      return typeof event.at === 'object'
        ? {
            ...flow,
            place: 'review',
            lost: event.at.lost,
            busy: 'look',
            held: null,
            note: null,
            said: null,
          }
        : { ...flow, busy: 'look', held: null, note: null }
    case 'looked': {
      if (flow.busy !== 'look') return flow
      const { answer, until } = event
      const idle: Flow = {
        ...flow,
        busy: null,
        held: until ? { step: 'remove', until } : null,
      }
      return answer === 'none'
        ? { ...idle, place: 'home', said: null }
        : { ...idle, said: answer ?? { kind: 'unclear' } }
    }
    case 'ready': {
      if (flow.busy) return flow
      const { step, result } = event
      if ('until' in result)
        return result.until === flow.held?.until && !result.step
          ? flow
          : {
              ...flow,
              held: { step, until: result.until },
              said: result.step ?? flow.said,
            }
      const { answer } = result
      return {
        ...flow,
        held: null,
        made: null,
        ...(answer?.kind === 'sign_in_again' && answer.why === 'fresh_required'
          ? { place: 'confirm', said: null }
          : { said: answer ?? { kind: 'unclear' } }),
      }
    }
    case 'lapsed':
      return flow.busy ? flow : { ...flow, held: null }
    case 'press':
      return flow.busy ? flow : { ...flow, busy: event.step, note: null }
    case 'end': {
      if (flow.busy !== event.step) return flow
      const idle: Flow = { ...flow, busy: null, held: null, made: null }
      const { result } = event
      switch (result.end) {
        case 'next': {
          const next = after(event.step)
          return {
            ...idle,
            place: next ?? flow.place,
            made: next === 'check' || next === 'approve' ? next : null,
            said: null,
          }
        }
        case 'cancelled':
          return {
            ...idle,
            held: flow.held,
            made: flow.made,
            note: 'cancelled',
          }
        case 'stale':
          return { ...idle, made: flow.made }
        case 'held':
          return { ...idle, said: { kind: 'held' } }
        case 'silent':
          return { ...idle, said: { kind: 'unclear' } }
        case 'answered': {
          const { answer } = result
          if (event.step === 'test' && answer?.kind === 'done')
            return { ...idle, note: 'works', said: null, place: 'home' }
          // Another passkey was used than the one to test.
          if (event.step === 'test' && answer?.kind === 'needs_test')
            return { ...idle, note: 'other', said: null, place: 'test' }
          return {
            ...idle,
            made: isMade(event.step, answer) ? 'approve' : null,
            said: answer ?? { kind: 'unclear' },
          }
        }
      }
    }
  }
}
