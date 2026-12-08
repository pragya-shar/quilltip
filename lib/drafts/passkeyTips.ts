/**
 * The tips block for a writer whose account is a passkey account: what it
 * says and which one action it offers, from the account's stage and the
 * turning-on request's state. Pure: no React, no network.
 *
 * A writer with no passkey, or with a sign-in-only passkey because they
 * have a wallet, is not this block's (null): the wallet's tips step applies.
 */
import {
  TIPS_NOT_HERE_STEP,
  stellarNetworkName,
  type RegistrationState,
} from './tipsRegistrar'
import { WRITER_SHARE } from './writerShare'

/** `myPasskey.account.stage`, with 'none' (no passkey) and 'wallet' (a
 * sign-in-only passkey: the writer has a wallet). */
export type PasskeyStage = 'none' | 'wallet' | 'setting-up' | 'ready' | 'failed'

/** The turning-on request, as the passkey work's `useTurnOnTips` gives it. */
export type TurnOnTipsState =
  | 'idle'
  | 'checking'
  | 'ready'
  | 'approving'
  | 'sending'
  | 'confirming'
  | 'on'
  | 'refused'
  | 'changed'
  | 'failed'
  /** The held request ran out of time: a press checks again. */
  | 'expired'
  /** Quilltip's budget for turning tips on is spent for today. */
  | 'budget'
  /** Too many tries for now. */
  | 'limited'
  /** Two other articles' requests are open. */
  | 'waiting'

/** Whether a writer's passkey can be made, and tips turned on with it, on
 * this deployment (Convex settings; undefined while loading). */
export type PasskeyAvailability = {
  registration: boolean
  turnOnTips: boolean
}

export type PasskeyTipsAction =
  /** Turn on tips; `waits` while the account opens or the request is checked. */
  | { kind: 'turn-on'; label: string; waits: boolean }
  | { kind: 'retry'; label: string }
  | { kind: 'retry-account'; label: string }

export type PasskeyTipsView = {
  /** Null: draw nothing yet (still loading). */
  words: string | null
  action: PasskeyTipsAction | null
  /** The request is with the passkey or the network. */
  busy: boolean
}

/** Past this, an opening account is said to be slow. */
export const ACCOUNT_SLOW_MS = 10_000

export const PASSKEY_TIPS_WORDS = {
  interim: 'Tips are not on for passkey accounts yet.',
  opening: 'Your account is opening. Tips can be turned on in a moment.',
  didNotOpen: 'Your account did not open. Your article is live; tips can wait.',
  later: 'Try again later. Your article stays published.',
  off: 'Tips are off for this article until you turn them on.',
  checking: 'Checking that tips are on. This can take a minute.',
  on: `Tips: On. You keep ${WRITER_SHARE} of every tip.`,
  refused:
    'Tips are still off. Nothing was approved. Your article stays published.',
  failed:
    'Tips are still off. The network did not confirm it, and nothing changed. Your article stays published.',
  changed: 'This article changed, so nothing was approved. Try again.',
  expired:
    'This request ran out of time, so nothing was approved. Check again, then turn on tips.',
  budget:
    'Quilltip has turned on tips for as many articles as it can today. Try again tomorrow. Your article stays published.',
  limited:
    'Too many tries for now, so nothing was approved. Try again later. Your article stays published.',
  waiting:
    'Two other articles are waiting for your passkey, so nothing was approved. Try again in a few minutes. Your article stays published.',
} as const

/** The configured network is slower than usual. */
export const slowWords = (network: string) =>
  `${network} is slower than usual. Your article is live; tips can wait.`

const approving = (title: string, network: string) =>
  `Turning on tips. Your passkey approves one thing: register “${title.trim() || 'Untitled'}” for tips. ${network}. No money moves.`

/**
 * What the block shows, or null when the wallet's tips step applies.
 * `slow`: the account has been opening past `ACCOUNT_SLOW_MS`.
 * `retryRefused`: `retryMyAccount` answered false (a limit, a conflict).
 */
export function passkeyTipsView(input: {
  stage: PasskeyStage | undefined
  availability: PasskeyAvailability | undefined
  /** The article's registration state (`publishing.registrationState`). */
  registration: RegistrationState | null | undefined
  tips: TurnOnTipsState
  title: string
  slow?: boolean
  retryRefused?: boolean
  /** The configured network's name (`stellarNetworkName`). */
  network?: string
  /** This page cannot sign for the account: the build names no verifier,
   * or one other than the account's own. Fails closed: no share, no action. */
  closed?: boolean
}): PasskeyTipsView | null {
  const { stage, availability, tips } = input
  const network = input.network ?? stellarNetworkName()
  if (stage === 'none' || stage === 'wallet') return null
  // Still loading: draw neither the block nor the wallet's step.
  if (
    stage === undefined ||
    availability === undefined ||
    input.registration === undefined
  )
    return { words: null, action: null, busy: false }
  // Tips cannot be had here at all: said first, with no share.
  if (input.registration?.state === 'unavailable')
    return { words: TIPS_NOT_HERE_STEP, action: null, busy: false }
  if (!availability.turnOnTips)
    return { words: PASSKEY_TIPS_WORDS.interim, action: null, busy: false }
  // On already: said whatever this page can sign.
  if (input.registration?.state === 'registered')
    return { words: PASSKEY_TIPS_WORDS.on, action: null, busy: false }
  if (input.closed)
    return { words: TIPS_NOT_HERE_STEP, action: null, busy: false }
  const turnOn = (
    waits: boolean,
    label = 'Turn on tips'
  ): PasskeyTipsAction => ({
    kind: 'turn-on',
    label,
    waits,
  })
  if (stage === 'setting-up')
    return {
      words: input.slow ? slowWords(network) : PASSKEY_TIPS_WORDS.opening,
      action: turnOn(true),
      busy: false,
    }
  if (stage === 'failed')
    return input.retryRefused
      ? { words: PASSKEY_TIPS_WORDS.later, action: null, busy: false }
      : {
          words: PASSKEY_TIPS_WORDS.didNotOpen,
          action: { kind: 'retry-account', label: 'Try again' },
          busy: false,
        }
  switch (tips) {
    case 'idle':
    case 'checking':
      // A tap now opens no prompt; the button says why.
      return {
        words: PASSKEY_TIPS_WORDS.off,
        action: turnOn(true, 'Checking…'),
        busy: false,
      }
    case 'ready':
      return {
        words: PASSKEY_TIPS_WORDS.off,
        action: turnOn(false),
        busy: false,
      }
    case 'approving':
      return {
        words: approving(input.title, network),
        action: null,
        busy: true,
      }
    case 'sending':
    case 'confirming':
      return { words: PASSKEY_TIPS_WORDS.checking, action: null, busy: true }
    case 'on':
      return { words: PASSKEY_TIPS_WORDS.on, action: null, busy: false }
    case 'refused':
      return {
        words: PASSKEY_TIPS_WORDS.refused,
        action: { kind: 'retry', label: 'Try again' },
        busy: false,
      }
    case 'failed':
      return {
        words: PASSKEY_TIPS_WORDS.failed,
        action: { kind: 'retry', label: 'Try again' },
        busy: false,
      }
    case 'changed':
      return {
        words: PASSKEY_TIPS_WORDS.changed,
        action: { kind: 'retry', label: 'Try again' },
        busy: false,
      }
    case 'expired':
      return {
        words: PASSKEY_TIPS_WORDS.expired,
        action: { kind: 'retry', label: 'Check again' },
        busy: false,
      }
    case 'budget':
      return { words: PASSKEY_TIPS_WORDS.budget, action: null, busy: false }
    case 'limited':
      return { words: PASSKEY_TIPS_WORDS.limited, action: null, busy: false }
    case 'waiting':
      return { words: PASSKEY_TIPS_WORDS.waiting, action: null, busy: false }
  }
}
