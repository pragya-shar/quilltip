/**
 * An emulated account's passkeys, for the sheet and the lines that lead to
 * it. No passkey, no prompt and no network: a press is answered after a
 * moment, as `window.__passkeys` says, and a change lands when the test
 * lands it. As on the server, the live read of a closed account says only
 * that it is closed (`CLOSED`); how it stands comes from a read of the
 * account.
 *
 *   ?passkeys=one | off (one, adding is off) | two | unproven
 *             | waiting | step (step 2 of 3)
 *             | act | act-own | act-unread | act-cost | wait
 *             | outside | outside-wait | cannot
 *             | added | added-two (a passkey added outside Quilltip, beside
 *               one or two of the person's own)
 */
import { useSyncExternalStore } from 'react'
import {
  isPlan,
  isUnread,
  type Look,
  type PressEnd,
  type PromptStep,
  type Ready,
} from '../../../components/you/passkeys/flow'
import type {
  PasskeysRead,
  PasskeysSource,
} from '../../../components/you/passkeys/source'
import type {
  BackupAnswer,
  MyPasskeys,
  PasskeyBackupSummary,
} from '../../../lib/passkey/backupAnswers'

type OwnPasskey = MyPasskeys['passkeys'][number]

const FIRST: OwnPasskey = {
  id: 'first',
  here: true,
  tested: true,
  addedAt: Date.UTC(2026, 11, 3, 12),
}
const BACKUP: OwnPasskey = {
  id: 'backup',
  here: false,
  tested: true,
  addedAt: Date.UTC(2026, 11, 28, 12),
}
const unfinished = (
  over: Partial<Extract<BackupAnswer, { kind: 'unfinished_removal' }>> = {}
): BackupAnswer => ({
  kind: 'unfinished_removal',
  variant: 'other_rule_active',
  costReason: false,
  cause: 'removal',
  mode: 'act',
  ...over,
})
const step = (doneCount: number, totalToday: number): BackupAnswer => ({
  kind: 'next_step',
  doneCount,
  totalToday,
  remainingTomorrow: 0,
  nextUsesEndDate: false,
})

/** The live read's word for a closed account. */
const closed = (cause: 'removal' | 'outside', mode: 'act' | 'wait' = 'act') =>
  unfinished({ cause, mode, variant: 'chain_unreadable' })

/** How each closed account stands, once it is read. */
const DETAIL: Record<string, BackupAnswer> = {
  step: step(1, 3),
  act: unfinished(),
  'act-own': unfinished({ variant: 'only_stay_key' }),
  'act-unread': closed('removal'),
  'act-cost': unfinished({ costReason: true }),
  outside: unfinished({ cause: 'outside' }),
  'outside-wait': unfinished({
    cause: 'outside',
    variant: 'only_stay_key',
    mode: 'wait',
  }),
  added: unfinished({ cause: 'outside' }),
  'added-two': unfinished({ cause: 'outside' }),
}
const isAdded = (state: string | null) => /^added/.test(state ?? '')
const WAITS: Record<string, BackupAnswer> = {
  waiting: { kind: 'waiting' },
  wait: unfinished({ variant: 'only_stay_key', mode: 'wait' }),
}

function first(state: string): MyPasskeys {
  const two = ['two', 'unproven', 'cannot', 'added-two'].includes(state)
  return {
    addEnabled: state !== 'off',
    passkeys: two
      ? [FIRST, { ...BACKUP, tested: state !== 'unproven' }]
      : [FIRST],
    now:
      WAITS[state] ??
      (state in DETAIL
        ? closed(
            /^(outside|added)/.test(state) ? 'outside' : 'removal',
            /-wait$/.test(state) ? 'wait' : 'act'
          )
        : null),
  }
}

function summaryOf(
  mine: MyPasskeys,
  changing: 'add' | 'remove' | null = null
): PasskeyBackupSummary {
  const { now, passkeys, addEnabled } = mine
  // The account closes with the approval, before the network confirms it.
  if (now?.kind === 'waiting' && changing === 'remove')
    return { addEnabled, state: 'closed_removal', closedMode: 'wait' }
  if (now?.kind === 'unfinished_removal')
    return {
      addEnabled,
      state: now.cause === 'removal' ? 'closed_removal' : 'closed_outside',
      closedMode: now.mode,
    }
  if (now?.kind === 'next_step')
    return { addEnabled, state: 'closed_removal', closedMode: 'act' }
  return {
    addEnabled,
    state:
      passkeys.length < 2
        ? 'one'
        : passkeys.every((k) => k.tested)
          ? 'two'
          : 'unproven',
  }
}

export type PasskeysControl = {
  /** The steps a removal takes. */
  steps: (n: number) => void
  /** The next press ends so, in place of what it would do. */
  endNext: (end: PressEnd) => void
  /** The next read answers so. */
  lookNext: (answer: BackupAnswer | 'none' | null) => void
  /** What the next prompt needs is refused so, or comes this much later. */
  readyNext: (next: Ready | { after: number }) => void
  /** How long what a prompt needs holds from now on. */
  holdsFor: (ms: number) => void
  /** Presses and reads wait for `release`. */
  hold: () => void
  release: () => void
  /** The change that waits is confirmed. */
  land: () => void
  /** The change that waits does not go through. */
  fail: () => void
  /** From now on an approval is confirmed before its answer comes. */
  atOnce: () => void
  /** The server's own word, as another tab or a later read leaves it. */
  set: (over: Partial<MyPasskeys>) => void
  /** The prompts opened, the reads asked for, and the prompts ended by the
   * page. */
  asked: () => string[]
  /** The prompts something was asked for ahead of a press. */
  prepared: () => string[]
  /** Whether the list of passkeys was read: only the open sheet reads it. */
  listed: () => boolean
}

declare global {
  interface Window {
    __passkeys: PasskeysControl
  }
}

const ANSWER_MS = 60

export function passkeysFixture(
  state: string | null,
  tell: (summary: PasskeyBackupSummary) => void
): PasskeysSource {
  let mine = first(state ?? 'one')
  let read: PasskeysRead = state
    ? { status: 'ready', reader: 'user-kim', mine }
    : { status: 'unread' }
  let detail = DETAIL[state ?? ''] ?? null
  let steps = state === 'step' ? 3 : 1
  let done = state === 'step' ? 1 : 0
  let changing: 'add' | 'remove' | null = null
  let added = isAdded(state)
  let before = mine.passkeys
  let forced: PressEnd | null = null
  let forcedLook: { answer: BackupAnswer | 'none' | null } | null =
    state === 'cannot'
      ? { answer: { kind: 'cannot_here', reason: 'too_many_rules' } }
      : null
  let quick = false
  let held: Promise<void> | null = null
  let release = () => {}
  const asked: string[] = []
  const prepared: string[] = []
  let forcedReady: Ready | { after: number } | null = null
  let holdsFor = 60_000
  /** As the live source: the same thing until it runs out. */
  const holdsUntil: Partial<Record<PromptStep, number>> = {}
  let listed = false
  const listeners = new Set<() => void>()
  const put = (over: Partial<MyPasskeys>) => {
    mine = { ...mine, ...over }
    read = { status: 'ready', reader: 'user-kim', mine }
    listeners.forEach((l) => l())
    tell(summaryOf(mine, changing))
  }
  const answered = (answer: BackupAnswer): PressEnd => ({
    end: 'answered',
    answer,
  })
  const pause = async () => {
    await new Promise((r) => setTimeout(r, ANSWER_MS))
    if (held) await held
  }

  /** As on the server: with no step done yet, everything is as it was. After
   * one, the account stays closed and asks for the same step again. */
  function fail() {
    changing = null
    put({
      passkeys: before,
      now: done > 0 ? closed('removal') : added ? closed('outside') : null,
    })
  }

  function land() {
    if (changing === 'add') {
      changing = null
      put({
        now: null,
        passkeys: [...mine.passkeys, { ...BACKUP, tested: false }],
      })
      return
    }
    // The lost passkey left the list with the first approval. One that was
    // added outside Quilltip never stood in it.
    const passkeys = added ? mine.passkeys : mine.passkeys.filter((k) => k.here)
    done += 1
    if (done < steps) {
      detail = step(done, steps)
      put({ passkeys, now: closed('removal') })
      return
    }
    done = 0
    detail = null
    changing = null
    added = false
    put({ passkeys, now: null })
  }

  async function press(
    name: PromptStep,
    signal: AbortSignal
  ): Promise<PressEnd> {
    asked.push(name)
    signal.addEventListener('abort', () => asked.push(`${name} ended`), {
      once: true,
    })
    await pause()
    if (forced) {
      const end = forced
      forced = null
      return end
    }
    switch (name) {
      case 'create':
      case 'check':
        return { end: 'next' }
      case 'test':
        put({ passkeys: mine.passkeys.map((k) => ({ ...k, tested: true })) })
        return answered({
          kind: 'done',
          action: 'add',
          onlyStayKeyVerified: false,
        })
      case 'approve':
      case 'remove': {
        changing = name === 'approve' ? 'add' : 'remove'
        const waiting: BackupAnswer =
          name === 'remove' && done + 1 < steps
            ? {
                kind: 'waiting',
                left: { step: done + 1, today: steps, tomorrow: 0 },
              }
            : { kind: 'waiting' }
        before = mine.passkeys
        // The first approval takes the lost passkey off the list.
        put({
          now: waiting,
          passkeys:
            name === 'remove' && !added ? before.filter((k) => k.here) : before,
        })
        if (!quick) return answered(waiting)
        land()
        return answered(
          detail ?? {
            kind: 'done',
            action: name === 'approve' ? 'add' : 'remove',
            onlyStayKeyVerified:
              name === 'remove' && mine.passkeys.length === 1,
          }
        )
      }
    }
  }

  window.__passkeys = {
    steps: (n) => void (steps = n),
    endNext: (end) => void (forced = end),
    lookNext: (answer) => void (forcedLook = { answer }),
    readyNext: (next) => void (forcedReady = next),
    holdsFor: (ms) => void (holdsFor = ms),
    hold: () => {
      held = new Promise((r) => (release = r))
    },
    release: () => {
      held = null
      release()
    },
    land,
    fail,
    atOnce: () => void (quick = true),
    set: put,
    asked: () => [...asked],
    prepared: () => [...prepared],
    listed: () => listed,
  }
  if (state) tell(summaryOf(mine))

  return {
    usePasskeys: () =>
      useSyncExternalStore(
        (l) => {
          listed = true
          listeners.add(l)
          return () => listeners.delete(l)
        },
        () => read
      ),
    ready: async (name) => {
      prepared.push(name)
      const next = forcedReady
      forcedReady = null
      await new Promise((r) =>
        setTimeout(r, next && 'after' in next ? next.after : ANSWER_MS)
      )
      if (next && !('after' in next)) return next
      const until = holdsUntil[name] ?? 0
      if (until <= Date.now()) holdsUntil[name] = Date.now() + holdsFor
      return { until: holdsUntil[name]! }
    },
    press,
    look: async (at: Look) => {
      asked.push('look')
      await pause()
      if (forcedLook) {
        const { answer } = forcedLook
        forcedLook = null
        return { answer }
      }
      return {
        answer: isPlan(at)
          ? step(0, steps)
          : isUnread(mine.now)
            ? detail
            : (mine.now ?? 'none'),
        added: added && mine.now?.kind === 'unfinished_removal',
      }
    },
    leave: () => void asked.push('left'),
    signIn: () => void asked.push('sign in'),
  }
}
