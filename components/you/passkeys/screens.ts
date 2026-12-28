import {
  isOpen,
  isUnread,
  type Flow,
  type Goal,
  type Look,
  type PromptStep,
  type Said,
} from './flow'
import { TIPPING_STOPPED } from '@/components/pocket/stoppedWords'
import type { BackupAnswer, MyPasskeys } from '@/lib/passkey/backupAnswers'
import {
  ANSWERS,
  BEFORE_ADDING,
  BEFORE_REMOVING,
  CONFIRM_FIRST,
  HOME,
  LOST_STILL_WORKS,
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
  | { press: PromptStep }
  | { sign: 'in' }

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
  if (!changed) return null
  return { action: count > flow.had! ? 'add' : 'remove', proven: false }
}

const back: Act = { label: 'Back', does: { go: 'home' }, busy: false }

export function screenOf(p: MyPasskeys, flow: Flow): Screen {
  const act = (label: string, does: Does): Act => ({
    label,
    does,
    // A prompt opens only inside its press, so its button waits until what
    // the prompt needs is here.
    busy:
      'press' in does
        ? flow.busy === does.press ||
          (flow.busy === null && flow.held?.step !== does.press)
        : flow.busy !== null && 'look' in does,
  })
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
  const testNow = act('Use the backup passkey', { press: 'test' })

  // An answer can arrive before the list that shows it: a test that passed is
  // not asked for again, and a backup not listed yet is not tested.
  const two = p.passkeys.length > 1
  const untested =
    flow.note !== 'works' && (!two || p.passkeys.some((k) => !k.tested))

  const end = finished(p, flow)
  if (end?.action === 'add')
    return untested
      ? screen('added', 'Backup passkey added', [ANSWERS.test], {
          main: testNow,
          back: { ...back, label: 'Later' },
        })
      : screen('added-tested', 'Backup passkey added', [HOME.two], { back })
  if (end)
    return screen(
      'removed',
      'Removed',
      [end.proven ? ONLY_YOURS : ANSWERS.removed],
      {
        main: p.addEnabled
          ? act('Add a new backup passkey', { go: 'create' })
          : null,
        back,
      }
    )

  const { said } = flow
  /** Nothing can be done here now, though the account is closed: what is known
   * of it is said, not that nothing changed. */
  const stands = said?.kind === 'retry_later' || said?.kind === 'retry_tomorrow'
  const open = (a: BackupAnswer): Screen | null => {
    switch (a.kind) {
      case 'waiting':
        return screen(
          'waiting',
          'Waiting for Stellar testnet',
          [ANSWERS.waiting],
          {
            waits: true,
          }
        )
      case 'next_step': {
        if (a.doneCount === 0) return null
        const n = a.totalToday
        const step = a.doneCount + 1
        return screen(
          `step-${step}`,
          `Step ${step} of ${n}`,
          [
            UNFINISHED.other_rule_active.removal,
            n > step ? BEFORE_REMOVING.inOneGo(n) : null,
            a.remainingTomorrow > 0
              ? BEFORE_REMOVING.tomorrow(a.remainingTomorrow)
              : null,
            a.nextUsesEndDate ? BEFORE_REMOVING.endDate : null,
          ],
          { main: act(`Approve step ${step} of ${n}`, { press: 'remove' }) }
        )
      }
      case 'unfinished_removal': {
        const at: Look = a.cause === 'removal' ? 'open' : 'account'
        if (a === p.now && isUnread(a) && !stands)
          return screen('unfinished-reading', TIPPING_STOPPED, [HOME.reading], {
            waits: true,
            reads: at,
          })
        return screen(
          `unfinished-${a.cause}-${a.variant}-${a.mode}`,
          TIPPING_STOPPED,
          [unfinishedLine(a)],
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
  const fromNow = p.now && open(p.now)
  if (fromNow) return fromNow

  switch (flow.place) {
    case 'confirm':
      return screen('confirm', 'Confirm it is you', [CONFIRM_FIRST], {
        main: act('Confirm your passkey', { press: 'confirm' }),
        back,
      })
    case 'create':
      return screen(
        'create',
        'Add a backup passkey',
        [
          BEFORE_ADDING.apart,
          BEFORE_ADDING.elsewhere,
          BEFORE_ADDING.control,
          BEFORE_ADDING.onlyHere,
          BEFORE_ADDING.asks,
        ],
        {
          main: act('Create the backup passkey', { press: 'create' }),
          back,
        }
      )
    case 'check':
      return screen(
        'check',
        'Use it once',
        ['The new passkey is saved. Use it once now, to see that it works.'],
        { main: act('Use the new passkey', { press: 'check' }), back }
      )
    case 'approve':
      return screen(
        'approve',
        'Approve it',
        [
          'The new passkey works. Approve it with the passkey you signed in with.',
        ],
        { main: act('Approve the backup passkey', { press: 'approve' }), back }
      )
    case 'test':
      return test()
    case 'review':
      return screen('reading', 'Remove the lost passkey', [HOME.reading], {
        waits: true,
        back,
      })
    case 'home':
      return home()
  }

  function saidScreen(a: Said): Screen | null {
    const lost = flow.place === 'review' && flow.lost ? flow.lost : null
    /** Starts over where the person was. */
    const again = act(
      'Try again',
      isOpen(p.now) || flow.place === 'home'
        ? { go: 'home' }
        : lost
          ? { look: { lost } }
          : { go: flow.place === 'test' ? 'test' : 'create' }
    )
    switch (a.kind) {
      case 'waiting':
      case 'unfinished_removal':
        return open(a)
      case 'next_step':
        return a.doneCount > 0 ? open(a) : lost ? review(a) : null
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
              a.kind === 'retry_later' ? TRY_LATER : TRY_TOMORROW,
            ]
              .filter(Boolean)
              .join(' '),
          ],
          { back }
        )
      case 'sign_in_again':
        return screen('sign-in', 'Sign in again', [ANSWERS.signIn], {
          main: act('Sign in', { sign: 'in' }),
        })
      case 'already_two':
        return screen('two', 'Two passkeys already', [ANSWERS.two], { back })
      case 'cannot_here':
        return screen('cannot', 'Not possible here', [ANSWERS.cannot], {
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
          look: lost
            ? { lost }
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

  function review(a: Extract<BackupAnswer, { kind: 'next_step' }>): Screen {
    const n = a.totalToday
    return screen(
      'review',
      'Remove the lost passkey',
      [
        BEFORE_REMOVING.effect,
        BEFORE_REMOVING.limit,
        n > 1 ? BEFORE_REMOVING.inOneGo(n) : BEFORE_REMOVING.once,
        a.remainingTomorrow > 0
          ? BEFORE_REMOVING.tomorrow(a.remainingTomorrow)
          : null,
        a.nextUsesEndDate ? BEFORE_REMOVING.endDate : null,
      ],
      {
        main: act(n > 1 ? `Approve step 1 of ${n}` : 'Remove the passkey', {
          press: 'remove',
        }),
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
