/**
 * The tips block for a writer whose account is a passkey account: what it
 * says and which one action it offers, from the account's stage and the
 * turning-on request's state. Pure: no React, no network.
 *
 * A writer with no passkey, or with a sign-in-only passkey because they
 * have a wallet, is not this block's (null): the wallet's tips step applies.
 */
import { PASSKEY_LOOK } from '@/lib/passkey/promptWait'
import {
  TESTNET_FOOT,
  TIPS_NOT_HERE_STEP,
  stellarNetworkName,
  type RegistrationState,
  type TipsState,
} from './tipsRegistrar'
import { WRITER_SHARE } from './writerShare'

/** `myPasskey.account.stage`, with 'none' (no passkey) and 'wallet' (a
 * sign-in-only passkey: the writer has a wallet). */
export type PasskeyStage = 'none' | 'wallet' | 'setting-up' | 'ready' | 'failed'

/** The turning-on request, as the passkey work's `useTurnOnTips` gives it. */
export type TurnOnTipsState =
  /** The block's own reads (the article, the account, the build's chain)
   * have not all answered: no press is possible yet. */
  | 'loading'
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
  /** The page's code for this did not load. */
  | 'unavailable'
  /** Refused for a reason a press cannot change: no press is offered. */
  | 'blocked'

/** Whether a writer's passkey can be made, and tips turned on with it, on
 * this deployment (Convex settings; undefined while loading). */
export type PasskeyAvailability = {
  registration: boolean
  turnOnTips: boolean
}

export type PasskeyTipsAction =
  /** The passkey approval, for the request held; `waits` while the account
   * opens or the request is checked. */
  | { kind: 'turn-on'; label: string; waits: boolean }
  /** A press that asks for a request: the first Turn on tips, Try again. */
  | { kind: 'retry'; label: string }
  /** Closes a passkey prompt nobody answered. */
  | { kind: 'cancel'; label: string }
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

/** Past this without an answer, and with no connection, the block says so. */
export const OFFLINE_AFTER_MS = 8_000

export const PASSKEY_TIPS_WORDS = {
  interim: 'Tips are not on for passkey accounts yet.',
  opening: 'Your account is opening. Tips can be turned on in a moment.',
  didNotOpen: 'Your account did not open. Your article is live; tips can wait.',
  later: 'Try again later. Your article stays published.',
  off: 'Tips are off for this article until you turn them on.',
  preparing: 'Preparing the request for your passkey.',
  offline:
    'No connection right now. Tips can be turned on when it is back. Your article stays published.',
  checking: 'Checking that tips are on. This can take a minute.',
  /** A request known to be sent (the server answered the submit, or its
   * record says sent) waits for the network. */
  confirmingOffline:
    'No connection right now. Your request was sent, and whether tips are on shows when it is back. Your article stays published.',
  /** Not known to be sent: the approval's submit may wait for the
   * connection, or the request's record has not loaded. */
  waitingOffline:
    'No connection right now. Whether tips are on shows when it is back. Your article stays published.',
  /** Said before the held request's words, after its passkey prompt ended
   * unused: closed, timed out, or refused by the browser (one error). */
  cancelled: 'The passkey was not used, so nothing was sent.',
  on: `Tips: On. You keep ${WRITER_SHARE} of every tip.`,
  refused:
    'Tips are still off. Nothing was approved. Your article stays published.',
  failed:
    'The network has not confirmed tips for this article. Try again to check where the request stands. Your article stays published.',
  changed: 'This article changed, so nothing was approved. Try again.',
  expired: 'This request ran out of time, so nothing was approved. Try again.',
  budget:
    'Quilltip has turned on tips for as many articles as it can today. Try again tomorrow. Your article stays published.',
  limited:
    'Too many tries for now, so nothing was approved. Try again later. Your article stays published.',
  waiting:
    'Two other articles are waiting for your passkey, so nothing was approved. Try again in a few minutes. Your article stays published.',
  unavailable:
    'Tips cannot be turned on right now. Your article stays published.',
  blocked:
    'Tips cannot be turned on for this article. Your article stays published.',
  notChecked:
    'This article could not be checked, so nothing was approved. Your article stays published.',
} as const

/**
 * The line under the block: where it states the share or offers to turn
 * tips on, it says the network too, in the wallet's tips step's words.
 */
export function passkeyTipsFoot(view: PasskeyTipsView): string | null {
  // Once per screen: words that name the network already say it.
  if (!view.words || /testnet/i.test(view.words)) return null
  const kind = view.action?.kind
  return view.words.includes(WRITER_SHARE) ||
    kind === 'retry' ||
    kind === 'turn-on'
    ? TESTNET_FOOT
    : null
}

/** The configured network is slower than usual. */
export const slowWords = (network: string) =>
  `${network} is slower than usual. Your article is live; tips can wait.`

const approves = (title: string, network: string) =>
  `Your passkey approves one thing: register “${title.trim() || 'Untitled'}” for tips. ${network}. No money moves.`
const approving = (title: string, network: string) =>
  `Turning on tips. ${approves(title, network)}`
const readyWords = (title: string, network: string) =>
  `Ready. ${approves(title, network)}`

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
  /** The account's answer for the article, checked against this block's
   * article, the signed-in writer and `title` (`lib/passkey/tipsArticle`). */
  article?: 'loading' | 'ok' | 'mismatch' | 'unavailable'
  /** Waiting for an answer (preparing, or a sent request being confirmed)
   * past `OFFLINE_AFTER_MS`, with no connection. */
  offline?: boolean
  /** Where the account's record says the request stands (`tipsState`):
   * after a reload the page holds no request of its own, and a request
   * sent before it is still being confirmed. */
  recorded?: TipsState['kind']
  /** The held request's passkey prompt closed with nothing approved. */
  cancelled?: boolean
  /** The passkey prompt has had no answer for `PASSKEY_HINT_MS`. */
  unanswered?: boolean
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
  // Another article, author or title than this block's: nothing is asked.
  if (input.article === 'mismatch')
    return { words: PASSKEY_TIPS_WORDS.notChecked, action: null, busy: false }
  if (input.article === 'unavailable')
    return { words: PASSKEY_TIPS_WORDS.unavailable, action: null, busy: false }
  const again = { kind: 'retry', label: 'Try again' } as const
  // A request is with the network: the page's own, or, with none of the
  // page's own (after a reload), one the account's record says was sent or
  // has not said which yet. Checking, with nothing to press, until the
  // network answers; with no connection, said so, and said to be sent only
  // when it is known to be.
  const ownRequest = tips !== 'loading' && tips !== 'idle'
  const known = ownRequest
    ? tips === 'confirming'
    : input.recorded === 'confirming'
  const withNetwork = ownRequest
    ? known || tips === 'sending'
    : known || input.recorded === 'loading'
  if (withNetwork)
    return {
      words: !input.offline
        ? PASSKEY_TIPS_WORDS.checking
        : known
          ? PASSKEY_TIPS_WORDS.confirmingOffline
          : PASSKEY_TIPS_WORDS.waitingOffline,
      action: null,
      busy: true,
    }
  // No answer and no connection: said plainly; the block comes back by
  // itself when the connection does.
  if (input.offline && (tips === 'loading' || tips === 'checking'))
    return { words: PASSKEY_TIPS_WORDS.offline, action: null, busy: false }
  switch (tips) {
    case 'loading':
      // Reached without a press: nothing is said of a request.
      return {
        words: PASSKEY_TIPS_WORDS.off,
        action: turnOn(true),
        busy: false,
      }
    case 'idle':
      // The press asks for the request; nothing is asked before it.
      return {
        words: PASSKEY_TIPS_WORDS.off,
        action: { kind: 'retry', label: 'Turn on tips' },
        busy: false,
      }
    case 'checking':
      // After a press: the request is prepared, and the passkey sheet opens
      // from the same press when the browser allows it. A tap now opens
      // nothing; the button says why.
      return {
        words: PASSKEY_TIPS_WORDS.preparing,
        action: turnOn(true, 'Preparing…'),
        busy: false,
      }
    case 'ready':
      // Held for a press when the sheet could not open from the first one,
      // or again after its prompt closed: said so, and one press opens it.
      return {
        words: input.cancelled
          ? `${PASSKEY_TIPS_WORDS.cancelled} ${approves(input.title, network)}`
          : readyWords(input.title, network),
        action: turnOn(false, 'Approve with passkey'),
        busy: false,
      }
    case 'approving':
      // No answer for a while: where to look, and the way out.
      if (input.unanswered)
        return {
          words: `${approving(input.title, network)} ${PASSKEY_LOOK}`,
          action: { kind: 'cancel', label: 'Cancel' },
          busy: false,
        }
      return {
        words: approving(input.title, network),
        action: null,
        busy: true,
      }
    case 'sending':
    case 'confirming':
      // Said above.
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
        action: again,
        busy: false,
      }
    // Asked again only on a press; the server says if the limit holds.
    case 'budget':
      return { words: PASSKEY_TIPS_WORDS.budget, action: again, busy: false }
    case 'limited':
      return { words: PASSKEY_TIPS_WORDS.limited, action: again, busy: false }
    case 'waiting':
      return { words: PASSKEY_TIPS_WORDS.waiting, action: again, busy: false }
    case 'unavailable':
      return {
        words: PASSKEY_TIPS_WORDS.unavailable,
        action: again,
        busy: false,
      }
    // The same press would get the same refusal: plain words, no button.
    case 'blocked':
      return { words: PASSKEY_TIPS_WORDS.blocked, action: null, busy: false }
  }
}
