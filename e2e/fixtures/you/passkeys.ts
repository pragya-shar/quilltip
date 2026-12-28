/**
 * An emulated account's passkeys, for the sheet and the lines that lead to
 * it. No passkey, no prompt and no network: a press is answered after a
 * moment, as `window.__passkeys` says, and a change lands when the test
 * lands it.
 *
 *   ?passkeys=one | off (one, adding is off) | two | unproven
 *             | waiting | step (step 2 of 3)
 *             | act | act-own | act-unread | act-cost | wait
 *             | outside | outside-wait | cannot
 */
import { useSyncExternalStore } from 'react'
import {
  isOpen,
  type PressEnd,
  type PromptStep,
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

const OPEN: Record<string, BackupAnswer> = {
  waiting: { kind: 'waiting' },
  step: step(1, 3),
  act: unfinished(),
  'act-own': unfinished({ variant: 'only_stay_key' }),
  'act-unread': unfinished({ variant: 'chain_unreadable' }),
  'act-cost': unfinished({ costReason: true }),
  wait: unfinished({ variant: 'only_stay_key', mode: 'wait' }),
  outside: unfinished({ cause: 'outside' }),
  'outside-wait': unfinished({
    cause: 'outside',
    variant: 'only_stay_key',
    mode: 'wait',
  }),
}

function first(state: string): MyPasskeys {
  const two = state === 'two' || state === 'unproven' || state === 'cannot'
  return {
    addEnabled: state !== 'off',
    passkeys: two
      ? [FIRST, { ...BACKUP, tested: state !== 'unproven' }]
      : [FIRST],
    now: OPEN[state] ?? null,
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
  lookNext: (answer: BackupAnswer | null) => void
  /** Presses and reads wait for `release`. */
  hold: () => void
  release: () => void
  /** The change that waits is confirmed. */
  land: () => void
  /** The server's own word, as another tab or a later read leaves it. */
  set: (over: Partial<MyPasskeys>) => void
  /** The prompts opened, the reads asked for, and the prompts ended by the
   * page. */
  asked: () => string[]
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
  let steps = 1
  let done = 0
  let changing: 'add' | 'remove' | null = null
  let forced: PressEnd | null = null
  let forcedLook: { answer: BackupAnswer | null } | null =
    state === 'cannot'
      ? { answer: { kind: 'cannot_here', reason: 'too_many_rules' } }
      : null
  let held: Promise<void> | null = null
  let release = () => {}
  const asked: string[] = []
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
      case 'remove':
        changing = name === 'approve' ? 'add' : 'remove'
        put({ now: { kind: 'waiting' } })
        return answered({ kind: 'waiting' })
    }
  }

  window.__passkeys = {
    steps: (n) => void (steps = n),
    endNext: (end) => void (forced = end),
    lookNext: (answer) => void (forcedLook = { answer }),
    hold: () => {
      held = new Promise((r) => (release = r))
    },
    release: () => {
      held = null
      release()
    },
    land: () => {
      if (changing === 'add') {
        changing = null
        put({
          now: null,
          passkeys: [...mine.passkeys, { ...BACKUP, tested: false }],
        })
        return
      }
      done += 1
      if (done < steps) return put({ now: step(done, steps) })
      done = 0
      changing = null
      put({
        passkeys: mine.passkeys.filter((k) => k.here),
        now: { kind: 'done', action: 'remove', onlyStayKeyVerified: true },
      })
    },
    set: put,
    asked: () => [...asked],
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
    ready: () => {},
    press,
    look: async () => {
      asked.push('look')
      await pause()
      if (forcedLook) {
        const { answer } = forcedLook
        forcedLook = null
        return answer
      }
      return isOpen(mine.now) ? mine.now : step(0, steps)
    },
    signIn: () => void asked.push('sign in'),
  }
}
