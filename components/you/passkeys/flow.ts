import type { Made, Plan, Prepared, PromptStep } from './prepared'
import type { MyPasskeys, BackupAnswer } from '@/lib/passkey/backupAnswers'

/**
 * What the sheet itself knows: where the person is, what the next prompt is
 * for, the prompt that is open and the last answer. The open change is the server's (`MyPasskeys.now`), so
 * a second tab and a sheet opened again show the same one.
 *
 * Each prompt has a press of its own: a phone's browser opens a passkey
 * prompt only inside a press.
 */

/** What was asked for ahead of a prompt. */
export type Ready =
  /** `step`: the step of a removal it is for, where it was prepared anew. */
  | { held: Prepared; step?: BackupAnswer }
  /** The server says no. Null: an answer this page does not know. */
  | { answer: BackupAnswer | null }

/** What is read: how the account stands, how its open removal goes on, or
 * what a removal takes: of a passkey added outside Quilltip, or a lost one. */
export type Look = 'account' | 'open' | Plan
export const isPlan = (at: Look): at is Plan =>
  at === 'added' || typeof at === 'object'

/** How the account stood when it was read. */
export type Looked = {
  /** `none`: nothing is open. Null: no clear answer. */
  answer: BackupAnswer | 'none' | null
  /** The step it names, as it was prepared. */
  held?: Prepared
  /** A passkey added outside Quilltip can be removed here, and none that the
   * person added in Quilltip goes with it. */
  added?: boolean
}

export type PressEnd =
  /** The prompt is done, and another one follows, for the passkey it made.
   * `held`: what that one needs, where it is here already. */
  | { end: 'next'; made: Made; held?: Prepared }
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

export type Place = 'home' | 'create' | 'check' | 'approve' | 'test' | 'review'

/** `held` and `unclear` are this page's own. */
export type Said = BackupAnswer | { kind: 'held' } | { kind: 'unclear' }

export type Flow = {
  place: Place
  /** The prompt that is open, or the read that runs. */
  busy: PromptStep | 'look' | null
  /** What was read last, or is read now. */
  at: Look | null
  /** What the button of this screen signs or answers. */
  held: Prepared | null
  /** The new passkey, once a device holds it. */
  made: Made | null
  /** The removal the person asked for. */
  plan: Plan | null
  /** `Looked.added`, for as long as `said` is that answer. */
  added: boolean
  /** A step of the open removal is done: the account opens again only when the
   * removal is finished. */
  begun: boolean
  /** An approval was given here, and it may have reached the server. */
  sent: boolean
  /** The step of the removal it was given for. The account asks for the same
   * one again only where that approval did not go through. */
  gave: number | null
  note: 'cancelled' | 'other' | 'works' | null
  /** The answer to the last press or read here, until the server's own word
   * changes. */
  said: Said | null
  /** The prompt `said` answers. Null: a read of the account does, or nothing
   * is said. */
  about: PromptStep | null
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
  | ({ type: 'looked' } & Looked)
  /** What the prompt of `step` needs has come, or is refused. */
  | { type: 'ready'; step: PromptStep; result: Ready }
  /** What was held ran out. */
  | { type: 'lapsed' }
  | { type: 'press'; step: PromptStep }
  | { type: 'end'; step: PromptStep; result: PressEnd }
  /** The sheet went away. */
  | { type: 'left' }

export const FLOW_START: Flow = {
  place: 'home',
  busy: null,
  at: null,
  held: null,
  made: null,
  plan: null,
  added: false,
  begun: false,
  sent: false,
  gave: null,
  note: null,
  said: null,
  about: null,
  had: null,
  sawOpen: false,
  read: null,
}

export const nowKey = (p: MyPasskeys) =>
  JSON.stringify([p.now, p.passkeys.length])

/** A change that has begun: it is shown whatever the person was doing. A plan
 * with no step done has changed nothing. */
export const isOpen = (a: Said | null): boolean =>
  a?.kind === 'waiting' ||
  a?.kind === 'unfinished_removal' ||
  (a?.kind === 'next_step' && a.doneCount > 0)

/** The account is closed, and the live read cannot say more: only a read of
 * the network can. */
export const isUnread = (
  a: BackupAnswer | null
): a is Extract<BackupAnswer, { kind: 'unfinished_removal' }> =>
  a?.kind === 'unfinished_removal' && a.variant === 'chain_unreadable'

/** No answer stands, so none is about a prompt. */
const UNSAID = { said: null, about: null } as const
/** Not signed before it was looked at once more. */
const rested = (held: Prepared | null): Prepared | null =>
  held?.until ? { ...held, until: 0 } : held
/** What a refused prompt is told as. An answer that would only show the same
 * button again is none: that button would wait for ever. */
function refusal(answer: BackupAnswer | null, to: PromptStep): Said {
  switch (answer?.kind) {
    case undefined:
    case 'done':
    case 'next_step':
      return { kind: 'unclear' }
    case 'needs_test':
      return to === 'test' ? { kind: 'unclear' } : answer!
    default:
      return answer!
  }
}
/** An answer the server's newer word (`p`) does not end: the account is only
 * known to be closed still, or a removal's end is what the list now shows. */
function agrees({ said }: Flow, { now, passkeys }: MyPasskeys): boolean {
  if (isUnread(now))
    return said?.kind === 'unfinished_removal'
      ? said.mode === now.mode && said.cause === now.cause
      : said?.kind === 'next_step' &&
          said.doneCount > 0 &&
          now.cause === 'removal'
  return (
    now === null &&
    said?.kind === 'done' &&
    said.action === 'remove' &&
    passkeys.length === 1
  )
}

/** A new passkey that was saved and used is not made again because its
 * approval did not go through. */
const isMade = (step: PromptStep, a: BackupAnswer | null): boolean =>
  a?.kind === 'retry_later' || a?.kind === 'retry_now'
    ? step === 'approve' || (step === 'check' && a.kind === 'retry_later')
    : false

export function flowNext(flow: Flow, event: FlowEvent): Flow {
  const next = step(flow, event)
  return next.said?.kind === 'next_step' && next.said.doneCount > 0
    ? { ...next, begun: true }
    : next
}

function step(flow: Flow, event: FlowEvent): Flow {
  switch (event.type) {
    case 'left':
      return FLOW_START
    case 'read': {
      const read = nowKey(event.passkeys)
      if (read === flow.read) return flow
      const count = event.passkeys.passkeys.length
      return {
        ...flow,
        read,
        // One more is a new one only where this sheet added it: a removal
        // that did not go through brings the lost passkey back.
        had:
          flow.had === null || (count > flow.had && flow.place !== 'approve')
            ? count
            : flow.had,
        sawOpen: flow.sawOpen || isOpen(event.passkeys.now),
        // Once the account is open again, that removal is over: a later change
        // is another one.
        gave: isOpen(event.passkeys.now) ? flow.gave : null,
        // An earlier answer never outlives the server's newer word, except
        // where the two agree.
        ...(agrees(flow, event.passkeys) ? {} : UNSAID),
      }
    }
    case 'go':
      return {
        ...flow,
        place: event.to === 'create' ? (flow.made?.step ?? 'create') : event.to,
        busy: null,
        begun: false,
        sent: false,
        note: null,
        ...UNSAID,
        had: event.passkeys.passkeys.length,
        sawOpen: isOpen(event.passkeys.now),
      }
    case 'look':
      if (flow.busy) return flow
      return {
        ...flow,
        ...(isPlan(event.at)
          ? {
              place: 'review',
              plan: event.at,
              begun: false,
              sent: false,
              gave: null,
              ...UNSAID,
              // Only an open account has a lost passkey to remove, and only a
              // closed one what was added outside Quilltip.
              sawOpen: event.at === 'added',
            }
          : {}),
        at: event.at,
        busy: 'look',
        held: null,
        note: null,
      }
    case 'looked': {
      if (flow.busy !== 'look') return flow
      const { answer, held = null, added = false } = event
      const idle: Flow = {
        ...flow,
        busy: null,
        held,
        added,
        about: null,
      }
      if (answer !== 'none')
        return { ...idle, said: answer ?? { kind: 'unclear' } }
      // What was approved here has ended. The live read can say so later than
      // this one, and what stood here says how it ended.
      return flow.sent
        ? { ...idle, said: flow.said?.kind === 'done' ? flow.said : null }
        : { ...idle, place: 'home', said: null }
    }
    case 'ready': {
      if (flow.busy) return flow
      const { result } = event
      if ('held' in result)
        return result.held === flow.held
          ? flow
          : {
              ...flow,
              held: result.held,
              // What the account says now, not an answer to a prompt.
              ...(result.step ? { said: result.step, about: null } : {}),
            }
      return {
        ...flow,
        held: null,
        made: null,
        said: refusal(result.answer, event.step),
        about: event.step,
      }
    }
    case 'lapsed':
      return flow.busy ? flow : { ...flow, held: rested(flow.held) }
    case 'press':
      return flow.busy
        ? flow
        : {
            ...flow,
            busy: event.step,
            note: null,
            // The answer to it can come after the server's own word.
            gave:
              event.step === 'remove' && flow.said?.kind === 'next_step'
                ? flow.said.doneCount + 1
                : flow.gave,
          }
    case 'end': {
      if (flow.busy !== event.step) return flow
      const { result } = event
      const approval = event.step === 'approve' || event.step === 'remove'
      const idle: Flow = {
        ...flow,
        busy: null,
        held: null,
        made: null,
        sent:
          flow.sent ||
          (approval && (result.end === 'answered' || result.end === 'silent')),
        gave:
          result.end === 'answered' || result.end === 'silent'
            ? flow.gave
            : null,
      }
      switch (result.end) {
        case 'next':
          return {
            ...idle,
            place: result.made.step,
            made: result.made,
            held: result.held ?? null,
            ...UNSAID,
          }
        case 'cancelled':
          return {
            ...idle,
            held: flow.held,
            made: flow.made,
            note: 'cancelled',
          }
        case 'stale':
          return { ...idle, held: rested(flow.held), made: flow.made }
        case 'held':
          return {
            ...idle,
            held: flow.held,
            said: { kind: 'held' },
            about: event.step,
          }
        case 'silent':
          return { ...idle, said: { kind: 'unclear' }, about: event.step }
        case 'answered': {
          const { answer } = result
          if (event.step === 'test' && answer?.kind === 'done')
            return { ...idle, note: 'works', said: null, place: 'home' }
          // Another passkey was used than the one to test.
          if (event.step === 'test' && answer?.kind === 'needs_test')
            return { ...idle, note: 'other', said: null, place: 'test' }
          return {
            ...idle,
            made:
              flow.made && isMade(event.step, answer)
                ? { ...flow.made, step: 'approve' }
                : null,
            said: answer ?? { kind: 'unclear' },
            about: event.step,
          }
        }
      }
    }
  }
}
