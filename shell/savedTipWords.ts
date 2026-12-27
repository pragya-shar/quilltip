import type { FirstTipAbout } from './firstTipState'
import { firstTipTitle } from './firstTipWords'
import { PASSKEY_LOOK } from '@/lib/passkey/promptWait'
import { TESTNET_NOTE_SHORT } from '@/system/components/TestnetNote'

/**
 * Every sentence of a saved first tip: signed while the network costs too
 * much for a first gift, kept by Quilltip, and sent when the network is
 * cheaper. Loaded with the first tip's code, never in a page's first load.
 *
 * None of them says "sent" of a tip that is not accepted yet. Times are
 * said in the reader's own time zone.
 */

/** Why a saved tip ended without being sent. */
export type SavedTipEnd =
  | 'expired'
  | 'signed-out'
  | 'stopped'
  | 'dropped'
  | 'article-gone'
  | 'text-changed'
  | 'payout-changed'
  | 'price'
  | 'reset'
  | 'account'
  | 'other'

/** How long a tip is kept, when the server does not say. */
export const SAVED_TIP_DAYS = 7

const DAY_MS = 24 * 3600_000

/** A date and a time are never broken over two lines. */
const whole = (words: string) => words.replace(/\s/g, '\u00a0')

const day = (at: number) =>
  whole(
    new Date(at).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
  )

const time = (at: number) =>
  whole(
    new Date(at).toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    })
  )

const sameDay = (one: number, other: number) =>
  day(one) === day(other) && Math.abs(one - other) < DAY_MS

/** " for “title”", when the title is short enough to be named. */
const forTitle = (title: string | null) => {
  const shown = firstTipTitle(title)
  return shown ? ` for “${shown}”` : ''
}

const WHY: Record<SavedTipEnd, string> = {
  expired: `Its ${SAVED_TIP_DAYS} days ended before Quilltip could send it.`,
  'signed-out': 'Signing out dropped it.',
  // Pressed on another device or, after the passkey was used there, here.
  stopped: 'Quick tips were turned off for this device.',
  dropped: 'It was dropped.',
  'article-gone': 'The article was taken down.',
  'text-changed': 'The article changed after you saved it.',
  // Who is paid is the writer or, on a text it put up itself, Quilltip.
  'payout-changed': 'Where this tip is paid has changed.',
  price: 'The price of Lumens changed too much.',
  reset: 'Quilltip’s test contracts were replaced.',
  account: 'Your account changed after you saved it.',
  other: 'It could not go through.',
}

type Named = Pick<FirstTipAbout, 'amount' | 'writer'>

export const savedWords = {
  // The start sheet, before anything is signed.
  notice: (tip: string, gift: string, days: number) =>
    [
      `This ${tip} will be `,
      'saved, not sent',
      `. The network is too expensive for a first tip right now. When it is cheaper, Quilltip gives you ${gift} of practice money and sends this tip from it. If that does not happen within ${days} days, or if you sign out here or link a wallet, the tip is dropped.`,
    ] as const,
  // Above what can be saved: no tip is promised.
  noticeOver: [
    'The network is ',
    'too expensive for a first tip',
    ' right now. A smaller one can be saved, and sent when the network is cheaper.',
  ] as const,
  // The price rose after the press: the account is there, the tip is not.
  noticeNow: (tip: string, gift: string, days: number) =>
    [
      `This ${tip} can still be `,
      'saved, and sent later',
      `. The network became too expensive for a first tip. When it is cheaper, Quilltip gives you ${gift} of practice money and sends this tip from it. If that does not happen within ${days} days, or if you sign out here or link a wallet, the tip is dropped.`,
    ] as const,
  create: (tip: string) => `Save this ${tip} with a passkey`,
  // Signed in already: no passkey to make.
  save: (tip: string) => `Save this ${tip}`,
  overLimit: (limit: string) => `A saved tip can be up to ${limit}.`,
  passkeyLook: `${PASSKEY_LOOK} Nothing is saved until you confirm it.`,
  cancelled: 'No account was made. Nothing was saved.',
  // A wallet can tip at this price: the way on for a reader who has one.
  wallet: 'To tip now, create an account and link a Stellar wallet',

  // The press saved nothing: the account and its passkey are there.
  notSavedTitle: 'Your tip was not saved',
  /** By reason; a reason not here has the first tip's own words. */
  refused: {
    'save-closed': 'Quilltip cannot save a tip right now. Nothing was sent.',
    'save-limit':
      'Quilltip cannot save more tips today. You can try again tomorrow. Nothing was sent.',
    'already-saved':
      'Your account has a saved tip already, and only one is kept at a time. Nothing more was saved.',
    'not-first':
      'Only a first tip can be saved, and your account has had one. Nothing was sent.',
    article:
      'The article changed, or takes no tips right now. Nothing was sent.',
  },
  // The network is cheap again: the same tip goes in the usual way.
  cheaper: 'The network is cheaper now, so there is no need to save it.',
  confirmTitle: 'Confirm it’s you',
  confirm: 'Your tip is not saved yet. Confirm with your passkey to save it.',
  // No answer came: whether it is saved is not known.
  unknownTitle: 'Your tip may be saved',
  unknown: 'No answer came. Try again to check: it is never saved twice.',

  // The bar, from the passkey on.
  saving: 'Saving your tip',
  savingSlow: 'You can keep reading.',
  // A press while it is being saved: the tip named, never this press.
  stillSaving: ({ amount, writer, title }: FirstTipAbout) =>
    `Your first tip, ${amount} to ${writer}${forTitle(title)}, is still being saved.`,
  bar: 'Saved, not sent',
  /** The day it ends; on that day, the time. */
  barUntil: (endsAt: number, now: number) =>
    sameDay(endsAt, now)
      ? `Kept until ${time(endsAt)} today`
      : `Kept until ${day(endsAt)}`,
  // On another article's bar: whose tip it is stays in the sheet.
  barElsewhere: 'Your first tip is saved',
  barElsewhereDetail: 'Not sent yet',

  // The saved tip's own sheet, and the balance.
  title: 'Saved, not sent',
  tip: ({ amount, writer, title }: FirstTipAbout) =>
    `Your first tip: ${amount} to ${writer}${forTitle(title)}.`,
  /** The moment it ends, and what ends it before. */
  kept: (endsAt: number, elsewhere: boolean) =>
    `Quilltip sends it when the network is cheaper, by ${day(endsAt)} at ${time(endsAt)}. After that, or if you sign out ${elsewhere ? 'where you saved it' : 'here'} or link a wallet, it is dropped.`,
  tipAgain: 'You can tip again when it is sent.',
  practice: 'Your practice money comes with it.',
  see: 'See your saved tip',
  drop: 'Drop this tip',
  dropped: 'Your tip was dropped.',
  droppedDetail: 'Nothing was sent.',
  // No answer came: whether it was dropped is not known.
  dropUnknown: 'No answer came, so your tip may still be saved. Try again.',

  /** Above "Connect wallet" in the settings. */
  walletDrops: ({ amount, writer }: Named) =>
    `Your ${amount} tip to ${writer} is saved, not sent. Linking a wallet drops it.`,
  // Asked before a sign-out in the browser that saved it. The question can
  // stand on a page with no money figure, so it names testnet itself.
  signOut: ({ amount, writer }: Named) =>
    `Your ${amount} tip to ${writer} is saved, not sent. Signing out drops it. ${TESTNET_NOTE_SHORT}`,
  // The same with no network: the server cannot hear of this sign-out.
  signOutOffline: ({ amount, writer }: Named) =>
    `Your ${amount} tip to ${writer} is saved, not sent. You are offline, so signing out cannot drop it yet. Open Quilltip here again with a connection, and it is dropped. Until then it can still be sent. ${TESTNET_NOTE_SHORT}`,
  // On the page after a sign-out the server did not answer, in that tab only.
  leftOpen: 'Your saved tip is not dropped yet.',
  // However it ended: dropped by this sign-out, or over before it.
  leftEnded: 'Your saved tip will not be sent.',
  leftSent: 'Your saved tip was already sent.',

  // Its end, said once.
  sent: ({ amount, writer }: Named, sentAt: number | null, now: number) =>
    `Your saved ${amount} tip to ${writer} was sent${
      sentAt === null || sameDay(sentAt, now) ? '' : ` on ${day(sentAt)}`
    }.`,
  /** With the article's title (`named`), on another article's bar. */
  notSent: ({ amount, writer, title }: FirstTipAbout, named: boolean) =>
    `Your saved ${amount} tip to ${writer}${named ? forTitle(title) : ''} was not sent.`,
  why: (reason: string | undefined) => WHY[reason as SavedTipEnd] ?? WHY.other,
} as const
