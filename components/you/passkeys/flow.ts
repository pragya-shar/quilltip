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
export type PromptStep = 'create' | 'check' | 'approve' | 'test' | 'remove'

export type PressEnd =
  /** The prompt is done and the next one is ready. */
  | { end: 'next' }
  /** The server's answer; null: one this page does not know. */
  | { end: 'answered'; answer: BackupAnswer | null }
  /** The person closed the prompt. Nothing was sent. */
  | { end: 'cancelled' }
  /** The password manager holds a passkey of this account already. */
  | { end: 'held' }
  /** No answer came: it may or may not have arrived. */
  | { end: 'silent' }

export type Place = 'home' | 'create' | 'check' | 'approve' | 'review'

/** `held` and `unclear` are this page's own. */
export type Said = BackupAnswer | { kind: 'held' } | { kind: 'unclear' }

export type Flow = {
  place: Place
  /** The prompt that is open, or the read that runs. */
  busy: PromptStep | 'look' | null
  note: 'cancelled' | 'works' | null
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

export type FlowEvent =
  | { type: 'read'; passkeys: MyPasskeys }
  | { type: 'go'; to: 'home' | 'create'; passkeys: MyPasskeys }
  /** Reads what removing the other passkey takes, or how an open change
   * stands. `review`: the person asked to remove one. */
  | { type: 'look'; review: boolean }
  | { type: 'looked'; answer: BackupAnswer | null }
  | { type: 'press'; step: PromptStep }
  | { type: 'end'; step: PromptStep; result: PressEnd }

export const FLOW_START: Flow = {
  place: 'home',
  busy: null,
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

const AFTER: Partial<Record<PromptStep, Place>> = {
  create: 'check',
  check: 'approve',
}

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
        // before there was one.
        said: flow.read === null ? flow.said : null,
      }
    }
    case 'go':
      return {
        ...flow,
        place: event.to,
        busy: null,
        note: null,
        said: null,
        had: event.passkeys.passkeys.length,
        sawOpen: isOpen(event.passkeys.now),
      }
    case 'look':
      if (flow.busy) return flow
      return {
        ...flow,
        place: event.review ? 'review' : flow.place,
        busy: 'look',
        note: null,
        said: event.review ? null : flow.said,
      }
    case 'looked':
      return flow.busy === 'look'
        ? { ...flow, busy: null, said: event.answer ?? { kind: 'unclear' } }
        : flow
    case 'press':
      return flow.busy ? flow : { ...flow, busy: event.step, note: null }
    case 'end': {
      if (flow.busy !== event.step) return flow
      const idle: Flow = { ...flow, busy: null }
      const { result } = event
      switch (result.end) {
        case 'next':
          return { ...idle, place: AFTER[event.step] ?? flow.place, said: null }
        case 'cancelled':
          return { ...idle, note: 'cancelled' }
        case 'held':
          return { ...idle, said: { kind: 'held' } }
        case 'silent':
          return { ...idle, said: { kind: 'unclear' } }
        case 'answered':
          return event.step === 'test' && result.answer?.kind === 'done'
            ? { ...idle, note: 'works', said: null, place: 'home' }
            : { ...idle, said: result.answer ?? { kind: 'unclear' } }
      }
    }
  }
}
