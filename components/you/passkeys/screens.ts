import {
  isOpen,
  isUnread,
  type Flow,
  type Goal,
  type Look,
  type Said,
} from './flow'
import {
  answers,
  type Ask,
  type Made,
  type Plan,
  type Prepared,
} from './prepared'
import { TIPPING_STOPPED } from '@/components/pocket/stoppedWords'
import type { BackupAnswer, MyPasskeys } from '@/lib/passkey/backupAnswers'
import {
  ANSWERS,
  BEFORE_ADDING,
  BEFORE_REMOVING,
  HOME,
  LOST_STILL_WORKS,
  NEXT_STEP,
  ONLY_HERE,
  ONLY_YOURS,
  TRY_LATER,
  TRY_TOMORROW,
  UNFINISHED,
  unfinishedLine,
} from './words'

/** What a button does. */
export type Does =
  | { go: Goal }
  | { look: Look }
  /** Opens the prompt for `held`, which answers this very ask, or none. */
  | { press: Ask; held: Prepared | null }
  /** Out, and in again with a passkey: the sheet draws the control for it, and
   * no screen with it has anything else to press. */
  | { sign: 'out' }
  | { write: 'feedback' }

export type Act = { label: string; does: Does; busy: boolean }

export type Screen = {
  /** Another key is another screen: focus moves to it, and a press on its way
   * to the last one does nothing here. */
  key: string
  heading: string | null
  lines: string[]
  /** The person's passkeys, on the first screen only. */
  rows: { id: string; title: string; line: string; lost: Act | null }[]
  /** Something runs that the person need not press for. */
  waits: boolean
  /** The account is read by itself: the live read cannot say how a closed one
   * stands. */
  reads: Look | null
  /** The last press's outcome, where the screen stays. */
  note: string | null
  main: Act | null
  back: Act | null
}

const dateWords = (at: number) =>
  new Date(at).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

const NOTE = {
  cancelled: HOME.cancelled,
  other: HOME.otherUsed,
  works: HOME.works,
} as const

/** Whether a change ended while this sheet watched, and what it did. The
 * server's list can change before the press's own answer arrives, so the count
 * of passkeys counts too. */
export function finished(
  p: MyPasskeys,
  flow: Flow
): { action: 'add' | 'remove'; proven: boolean } | null {
  if (isOpen(p.now)) return null
  const count = p.passkeys.length
  const changed = flow.had !== null && count !== flow.had
  const said = flow.said?.kind === 'done' ? flow.said : null
  const end = said ?? (p.now?.kind === 'done' ? p.now : null)
  if (end && (said || flow.sawOpen || changed))
    return { action: end.action, proven: end.onlyStayKeyVerified }
  if (changed)
    return { action: count > flow.had! ? 'add' : 'remove', proven: false }
  // The list does not show the end of a removal that had begun before, nor of
  // what was added outside Quilltip. The account is open again, so it is gone.
  return flow.sawOpen &&
    (flow.begun || (flow.place === 'review' && flow.plan === 'added'))
    ? { action: 'remove', proven: false }
    : null
}

/**
 * The steps of a removal, today's and tomorrow's, as part of its screen's key.
 * Prepared anew, a removal can take another number of them. That is another
 * screen: it is read out, and a press meant for the old one is not taken.
 */
const stepsOf = (a: { totalToday: number; remainingTomorrow: number }) =>
  `${a.totalToday}-${a.remainingTomorrow}`

const back: Act = { label: 'Back', does: { go: 'home' }, busy: false }

/** When to try again, where the server says so. */
const whenAgain = (a: Said) =>
  a.kind === 'retry_later'
    ? TRY_LATER
    : a.kind === 'retry_tomorrow'
      ? TRY_TOMORROW
      : null

/** Why a backup that was just added is not tested here now. It is added: that
 * nothing changed is not said. */
const untestable = (a: Said) =>
  [HOME.untestable, whenAgain(a)].filter(Boolean).join(' ')

/** What the button of this screen needs for its prompt. */
export const wantedBy = ({ main }: Screen): Ask | null =>
  main && 'press' in main.does ? main.does.press : null

/** `supported`: this browser has passkeys, so that signing in with one can be
 * asked for. */
export function screenOf(p: MyPasskeys, flow: Flow, supported = true): Screen {
  const act = (label: string, does: Exclude<Does, { press: Ask }>): Act => ({
    label,
    does,
    busy: flow.busy === 'look' && 'look' in does && does.look === flow.at,
  })
  /** A prompt opens only inside its press, so its button waits until what the
   * prompt needs is here. */
  const prompt = (label: string, ask: Ask): Act => {
    const { held } = flow
    const here = answers(held, ask) && held.until > 0 ? held : null
    return {
      label,
      does: { press: ask, held: here },
      busy: flow.busy ? flow.busy === ask.step : !here,
    }
  }
  const screen = (
    key: string,
    heading: string | null,
    lines: (string | null)[],
    more: Partial<Screen> = {}
  ): Screen => ({
    key,
    heading,
    lines: lines.filter((line): line is string => line !== null),
    rows: [],
    waits: false,
    reads: null,
    note: flow.note && NOTE[flow.note],
    main: null,
    back: null,
    ...more,
  })
  const signIn = supported
    ? { line: ANSWERS.signIn, main: act('Sign out', { sign: 'out' }) }
    : { line: HOME.cannotUse, main: null }
  const testNow = prompt('Use the backup passkey', { step: 'test' })

  // An answer can arrive before the list that shows it: a test that passed is
  // not asked for again, and a backup not listed yet is not tested.
  const two = p.passkeys.length > 1
  const untested =
    flow.note !== 'works' && (!two || p.passkeys.some((k) => !k.tested))

  const end = finished(p, flow)
  // The answer to a test. The list can show an added backup before its approval
  // is answered: that answer is none about the test.
  const refused = flow.about === 'test' ? flow.said : null
  // An account that closed meanwhile says how it stands instead (below).
  if (end?.action === 'add' && !(refused && isOpen(refused))) {
    if (!untested)
      return screen(
        'added-tested',
        'Backup passkey added',
        [HOME.two, ONLY_HERE],
        { back }
      )
    const main = !refused
      ? testNow
      : refused.kind === 'sign_in_again'
        ? signIn.main
        : whenAgain(refused)
          ? null
          : act('Try again', { go: 'test' })
    return screen(
      refused ? `added-${refused.kind}` : 'added',
      'Backup passkey added',
      [
        !refused
          ? ANSWERS.test
          : refused.kind === 'sign_in_again'
            ? signIn.line
            : untestable(refused),
        ONLY_HERE,
      ],
      {
        main,
        // Nothing stands beside the way out of this session.
        back: main && 'sign' in main.does ? null : { ...back, label: 'Later' },
      }
    )
  }
  if (end?.action === 'remove')
    return screen(
      'removed',
      'Removed',
      [end.proven ? ONLY_YOURS : ANSWERS.removed],
      {
        main:
          p.addEnabled && !two
            ? act('Add a new backup passkey', { go: 'create' })
            : null,
        back,
      }
    )

  // What was approved here has ended, and it changed nothing.
  const said: Said | null =
    flow.said ??
    (flow.sent && p.now === null
      ? { kind: 'retry_now', lostStillWorks: flow.place === 'review' }
      : null)
  /** Nothing can be done here now, though the account is closed: what is known
   * of it is said, not that nothing changed. */
  const stands = said?.kind === 'retry_later' || said?.kind === 'retry_tomorrow'
  const open = (a: BackupAnswer): Screen | null => {
    switch (a.kind) {
      case 'waiting': {
        const { left } = a
        if (left)
          return screen(
            `waiting-${left.step}`,
            NEXT_STEP.heading(left.step, left.today),
            [
              left.step < left.today
                ? `${ANSWERS.stay} ${NEXT_STEP.comes(left.step + 1)}`
                : null,
              left.tomorrow > 0
                ? BEFORE_REMOVING.tomorrow(left.tomorrow)
                : null,
            ],
            { waits: true }
          )
        return screen(
          'waiting',
          'Waiting for Stellar testnet',
          [ANSWERS.waiting],
          { waits: true }
        )
      }
      case 'next_step': {
        if (a.doneCount === 0) return null
        const n = a.totalToday
        const step = a.doneCount + 1
        return screen(
          `step-${step}-of-${stepsOf(a)}`,
          `Step ${step} of ${n}`,
          [
            flow.gave === step ? NEXT_STEP.again : null,
            UNFINISHED.other_rule_active.removal,
            n > step ? BEFORE_REMOVING.inOneGo(n) : null,
            a.remainingTomorrow > 0
              ? BEFORE_REMOVING.tomorrow(a.remainingTomorrow)
              : null,
            a.nextUsesEndDate ? BEFORE_REMOVING.endDate : null,
          ],
          {
            main: prompt(`Approve step ${step} of ${n}`, {
              step: 'remove',
              of: 'open',
            }),
          }
        )
      }
      case 'unfinished_removal': {
        const at: Look = a.cause === 'removal' ? 'open' : 'account'
        if (a === p.now && isUnread(a) && !stands)
          return screen('unfinished-reading', TIPPING_STOPPED, [HOME.reading], {
            waits: true,
            reads: at,
          })
        if (flow.added && a.cause === 'outside' && a.mode === 'act')
          return screen(
            'unfinished-added',
            TIPPING_STOPPED,
            [
              // Its removal was approved here, and it is still there: the
              // account would not ask for it again after a step of it.
              flow.plan === 'added' && flow.gave !== null
                ? ANSWERS.unchanged
                : null,
              UNFINISHED.added,
            ],
            {
              main: act('Remove that passkey', { look: 'added' }),
              // For someone who removed it with the app that added it.
              back: act('Check again', { look: 'account' }),
            }
          )
        return screen(
          `unfinished-${a.cause}-${a.variant}-${a.mode}`,
          TIPPING_STOPPED,
          [
            unfinishedLine(a),
            // The refusal of a step stands beside how the account stands.
            stands && a === p.now && a.mode === 'act' && !a.costReason
              ? whenAgain(said)
              : null,
          ],
          {
            main:
              a.mode === 'wait'
                ? null
                : act(
                    a.variant === 'other_rule_active' && a.cause === 'removal'
                      ? 'Continue the removal'
                      : 'Check again',
                    { look: at }
                  ),
          }
        )
      }
      default:
        return null
    }
  }

  const fromSaid = said && saidScreen(said)
  if (fromSaid) return fromSaid
  // The removal of what was added is asked for while the account is closed.
  const planning =
    flow.busy === 'look' && flow.at === 'added' && isUnread(p.now)
  const fromNow = p.now && !planning && open(p.now)
  if (fromNow) return fromNow

  const { made } = flow
  switch (flow.place) {
    case 'check':
    case 'approve':
      return made ? going(made) : create()
    case 'create':
      return create()
    case 'test':
      return test()
    case 'review':
      return flow.busy === 'look'
        ? screen('reading', planHeading(), [HOME.reading], {
            waits: true,
            back,
          })
        : home()
    case 'home':
      return home()
  }

  function create(): Screen {
    return screen(
      'create',
      'Add a backup passkey',
      [BEFORE_ADDING.apart, BEFORE_ADDING.control, BEFORE_ADDING.asks],
      { main: prompt('Create the backup passkey', { step: 'create' }), back }
    )
  }

  function going(made: Made): Screen {
    return made.step === 'check'
      ? screen(
          'check',
          'Use it once',
          ['The new passkey is saved. Use it once now, to see that it works.'],
          { main: prompt('Use the new passkey', { step: 'check', made }), back }
        )
      : screen(
          'approve',
          'Approve it',
          [
            'The new passkey works. Approve it with the passkey you signed in with.',
          ],
          {
            main: prompt('Approve the backup passkey', {
              step: 'approve',
              made,
            }),
            back,
          }
        )
  }

  function planHeading() {
    return flow.plan === 'added'
      ? 'Remove that passkey'
      : 'Remove the lost passkey'
  }

  function saidScreen(a: Said): Screen | null {
    const plan = flow.place === 'review' ? flow.plan : null
    /** Starts over where the person was. */
    const again = act(
      'Try again',
      isOpen(p.now) || flow.place === 'home'
        ? { go: 'home' }
        : plan
          ? { look: plan }
          : { go: flow.place === 'test' ? 'test' : 'create' }
    )
    switch (a.kind) {
      case 'waiting':
      case 'unfinished_removal':
        return open(a)
      case 'next_step':
        return a.doneCount > 0 ? open(a) : plan ? review(a, plan) : null
      case 'needs_test':
        return test()
      case 'retry_now':
        if (a.duplicate) return same()
        if (a.needsReconcile) return unclear()
        return screen(
          'unchanged',
          'Nothing changed',
          [
            a.lostStillWorks
              ? `${ANSWERS.unchanged} ${LOST_STILL_WORKS}`
              : ANSWERS.unchanged,
          ],
          { main: again, back: isOpen(p.now) ? null : back }
        )
      case 'held':
        return same()
      case 'retry_later':
      case 'retry_tomorrow':
        if (p.now?.kind === 'unfinished_removal') return open(p.now)
        return screen(
          a.kind,
          'Not possible right now',
          [
            [
              ANSWERS.notNow,
              a.lostStillWorks ? LOST_STILL_WORKS : null,
              whenAgain(a),
            ]
              .filter(Boolean)
              .join(' '),
          ],
          { back }
        )
      case 'sign_in_again':
        return screen('sign-in', 'Sign in again', [signIn.line], {
          main: signIn.main,
        })
      case 'already_two':
        return screen('two', 'Two passkeys already', [ANSWERS.two], { back })
      case 'cannot_here':
        return screen('cannot', 'Not possible here', [ANSWERS.cannot], {
          main: act('Send feedback', { write: 'feedback' }),
          back,
        })
      case 'busy':
      case 'unclear':
        return unclear()
      case 'done':
        return null
    }
    function unclear() {
      return screen('unclear', 'No clear answer', [ANSWERS.unclear], {
        main: act('Check again', {
          look: plan
            ? plan
            : p.now?.kind === 'unfinished_removal' && p.now.cause === 'removal'
              ? 'open'
              : 'account',
        }),
      })
    }
  }

  function test(): Screen {
    return screen('test', 'Test your backup passkey', [ANSWERS.test], {
      main: testNow,
      back,
    })
  }

  function same(): Screen {
    return screen('same', 'Choose another place', [ANSWERS.same], {
      main: act('Try again', { go: 'create' }),
      back,
    })
  }

  function review(
    a: Extract<BackupAnswer, { kind: 'next_step' }>,
    plan: Plan
  ): Screen {
    const n = a.totalToday
    const oneStep = n === 1 && a.remainingTomorrow === 0
    const added = plan === 'added'
    return screen(
      `review-${stepsOf(a)}`,
      planHeading(),
      [
        added ? BEFORE_REMOVING.addedEffect : BEFORE_REMOVING.effect,
        (added ? BEFORE_REMOVING.addedLimit : BEFORE_REMOVING.limit)(oneStep),
        oneStep ? BEFORE_REMOVING.once : null,
        n > 1 ? BEFORE_REMOVING.inOneGo(n) : null,
        a.remainingTomorrow > 0
          ? BEFORE_REMOVING.tomorrow(a.remainingTomorrow)
          : null,
        a.nextUsesEndDate ? BEFORE_REMOVING.endDate : null,
      ],
      {
        main: prompt(
          n > 1
            ? `Approve step 1 of ${n}`
            : added
              ? 'Remove that passkey'
              : 'Remove the passkey',
          { step: 'remove', of: plan }
        ),
        back,
      }
    )
  }

  function home(): Screen {
    const { passkeys } = p
    // Only the passkey that stays can remove the other one.
    const signedInWithOne = passkeys.some((k) => k.here)
    const title = (k: MyPasskeys['passkeys'][number]) =>
      k.here ? HOME.here : signedInWithOne ? HOME.other : HOME.unknown
    return screen(
      // The tested backup takes the button away, and the focus on it.
      two && untested ? 'home-untested' : 'home',
      null,
      [
        two
          ? untested
            ? ANSWERS.test
            : HOME.two
          : `${HOME.one} ${p.addEnabled ? HOME.addOn : HOME.addOff}`,
      ],
      {
        rows: passkeys.map((k) => ({
          id: k.id,
          title: title(k),
          line: `Added ${dateWords(k.addedAt)}${
            two && untested && !k.tested ? ` · ${HOME.untested}` : ''
          }`,
          lost:
            two && signedInWithOne && !k.here
              ? act('I lost this passkey', { look: { lost: k.id } })
              : null,
        })),
        main: two
          ? untested
            ? act('Test the backup passkey', { go: 'test' })
            : null
          : p.addEnabled
            ? act('Add a backup passkey', { go: 'create' })
            : null,
      }
    )
  }
}
