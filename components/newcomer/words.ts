import { firstTipTitle, goToFirstTipArticle } from '@/shell/firstTipWords'
import { savedWords } from '@/shell/savedTipWords'

/**
 * Every sentence of a newcomer's first tip, in one place. Amounts come in
 * as the money layer wrote them ("$1", "$5"); nothing here formats money.
 * Each view names testnet once at most.
 */
import type { GiftRefusal, SaveRefusal } from './services'
import { PAGE_RETIRED_WORDS } from '@/lib/passkey/pageRetired'
import { PASSKEY_LOOK } from '@/lib/passkey/promptWait'
import { TAB_KEY_PROTECTION } from '@/lib/copy/tab'

const confirmForTip =
  'Your tip was not sent. Sign in again with your passkey to send it.'

/** Why the tip was not sent, after the passkey. */
/** 'unanswered': the grant had no answer within its bound; the tip never
 * left this browser. 'not-open': the same, and the server last said the
 * account is not open yet. */
export type Refusal =
  | GiftRefusal
  | SaveRefusal
  | 'device'
  | 'unanswered'
  | 'not-open'
  | 'other-account'
  | 'reader-changed'

/** This connection's part of the day's first gifts is used up. */
const CONNECTION_LIMIT =
  'This connection has used up its practice money for new readers today. Your passkey is saved. Tip over another connection, such as mobile data'

/** An account that may not have opened is never called ready. */
const gives = (opened: boolean) =>
  opened ? 'Your account is ready. Quilltip gives you ' : 'Quilltip gives you '

export const words = {
  to: (writer: string) => `to ${writer}`,
  // The chosen words' name to a screen reader, where they scroll.
  chosen: 'The words you chose',

  // The start sheet.
  notice: (gift: string, tip: string) =>
    [
      'A passkey gives you a Quilltip account and ',
      `${gift} of practice money`,
      `. This ${tip} comes out of it, and the rest is ready to tip from this phone.`,
    ] as const,
  // The tip is the whole gift: no remainder to promise.
  noticeAll: (gift: string) =>
    [
      'A passkey gives you a Quilltip account and ',
      `${gift} of practice money`,
      '. This tip uses all of it.',
    ] as const,
  // Above what a first tip can be: no sum this tip takes is stated.
  noticeOver: (gift: string) =>
    [
      'A passkey gives you a Quilltip account and ',
      `${gift} of practice money`,
      '.',
    ] as const,
  create: (tip: string) => `Create a passkey and tip ${tip}`,
  // Signed in already, practice money never started: no passkey, and a
  // notice true for someone who has an account.
  getGift: (gift: string, tip: string) => `Get ${gift} and tip ${tip}`,
  noticeReady: (gift: string, tip: string, opened = true) =>
    [
      gives(opened),
      `${gift} of practice money`,
      `. This ${tip} comes out of it, and the rest is ready to tip from this phone.`,
    ] as const,
  noticeReadyAll: (gift: string, opened = true) =>
    [
      gives(opened),
      `${gift} of practice money`,
      '. This tip uses all of it.',
    ] as const,
  noticeReadyOver: (gift: string, opened = true) =>
    [gives(opened), `${gift} of practice money`, '.'] as const,
  // Try again after an unknown outcome, when it signs in first.
  signInAndTip: (tip: string) => `Sign in and tip ${tip}`,
  overLimit: (limit: string) => `A first tip can be up to ${limit}.`,
  changeAmount: 'Change the amount',
  waitingForPasskey: 'Waiting for your passkey',
  // The prompt stands unanswered (PASSKEY_HINT_MS): where to look.
  passkeyLook: `${PASSKEY_LOOK} Nothing is sent until you confirm it.`,
  // The device answered, the server has not.
  passkeyAnswered:
    'Your passkey worked. Quilltip is taking longer than usual to open your account. You can keep reading.',
  cancel: 'Cancel',
  haveAccount: 'I have an account',
  // The wallet way starts with an email account; the wallet is linked
  // after it (Add money). The words say so before the press.
  wallet: 'Create an account, then link a Stellar wallet',
  savesPasskey: 'Your phone saves the passkey with your passwords.',
  fine: 'Quilltip runs on Stellar testnet. Tips have no cash value. By continuing you agree to the ',
  terms: 'Terms',

  // Back on the start sheet, under the primary.
  // Never "no passkey": a challenge that ended is said so too, and by then
  // the device may have saved one.
  cancelled: 'No account was made. Nothing was sent.',
  // Notes sit above the primary and take no space until they have words.
  createFailed: 'That did not work. Nothing was sent.',
  exists: 'This phone has a passkey. Nothing was sent.',
  offline: 'You are offline. Nothing was sent.',
  // A prepare refused for a reason that is not the network.
  notStarted: 'This tip could not be started, so nothing was sent.',
  /** Another account's session signed this page out, and it was not
   * loaded again: no passkey is made here. */
  pageRetired: PAGE_RETIRED_WORDS,
  /** The press found the reader signed in: no passkey was made. */
  signedIn: 'You are already signed in. Nothing was sent.',
  /** Site storage refused a write probe at the press: no passkey was made. */
  storage:
    'This browser cannot save what tipping needs on this device. Allowing site data for Quilltip, or another browser, may fix this.',
  // The challenge aged out: a new one came; WebKit needs a second tap.
  tapAgain: 'Tap once more to create your passkey.',
  // The in-app view's Copy link, when copying did not work.
  copyFailed: 'Copying did not work. Copy this link:',
  // The sign-in found no account for the passkey made before.
  lost: 'No account was made, so the tip was not sent. Your phone saved a passkey named Quilltip that cannot sign in. You can delete it from your passwords.',
  // No passkey now, before the prompt: which limit. The primary asks again.
  busy: {
    network:
      'No new account can be made from this network right now, so no passkey was made. Nothing was sent.',
    requests:
      'Many passkey requests are coming from this network right now, so no passkey was made. Nothing was sent. You can try again in a few minutes.',
    shared:
      'Passkeys are busy right now, so no passkey was made. Nothing was sent. You can try again in a few minutes.',
  },
  // After the prompt: a passkey was saved, no account was made.
  networkFull:
    'No new account can be made from this network right now, so the tip was not sent. Your phone saved a passkey named Quilltip that cannot sign in. You can delete it from your passwords.',
  // The sign-in with the saved passkey: no account yet, a late answer may
  // still make it. No countdown.
  notYetLead:
    'Your account is not confirmed yet. Your passkey is saved. Nothing was sent.',
  notYetWait: ' You can try again in a few minutes.',
  notYetNow: ' You can try again now.',
  // The account exists, and the system sheet was closed or found no
  // passkey: the browser gives both the same answer, so the words are true
  // for both and never send the reader away from a device that has it.
  passkeyNotUsed: 'Your passkey was not used, so nothing was sent.',
  savedElsewhere:
    'If you saved it on another phone or computer, you can sign in there.',
  signInPasskey: 'Sign in with a passkey',
  otherTabLead: 'A first tip is being set up in another Quilltip tab.',
  otherTabRest: ' Nothing is sent from this one.',
  // A press while a first tip is under way: the tip that will be sent is
  // named, never this press.
  stillSendingElsewhere: (tip: string, writer: string, title: string | null) =>
    firstTipTitle(title)
      ? `Your first tip, ${tip} to ${writer} for “${firstTipTitle(title)}”, is still being sent.`
      : `Your first tip, ${tip} to ${writer}, is still being sent.`,
  stillSendingLine: (tip: string) =>
    `Your first tip, ${tip} for the line you chose first, is still being sent.`,
  stillOpeningRest: ' Nothing is sent from this press.',
  // A view after a press on another article: the tip it is about, named,
  // and the way to the article that tip is for (its bar shows it).
  tipFor: (tip: string, writer: string, title: string | null) =>
    firstTipTitle(title)
      ? `Your first tip: ${tip} to ${writer} for “${firstTipTitle(title)}”`
      : `Your first tip: ${tip} to ${writer}`,
  backTo: goToFirstTipArticle,
  // The line above has named the tip: a reused sentence says which.
  yourFirstTip: (sentence: string) =>
    sentence.replace(/\b[Tt]he tip\b|\b[Tt]his tip\b/g, (m) =>
      m[0] === 'T' ? 'Your first tip' : 'your first tip'
    ),
  keepReading: 'Keep reading',
  tryAgain: 'Try again',

  // No passkey in this browser.
  inAppLead: "This app's browser cannot make a passkey.",
  // Say only what the link opens: the line when it carries the line's
  // anchor, else the article.
  inAppRest: ' Your browser opens on this article.',
  inAppRestLine: ' Your browser opens on this same line.',
  openInBrowser: 'Open in your browser',
  copyLink: 'Copy link',
  linkCopied: 'Link copied. Paste it in your browser.',
  oldLead: 'This browser cannot make a passkey.',

  // No practice money before the press.
  noGiftLead: 'Practice money is not available right now,',
  noGiftRest: ' so this tip needs a Stellar wallet.',
  noKeyLead: 'This browser cannot tip with practice money,',
  useWallet: 'Create account, then wallet',

  // On the bar from the passkey to the tip's own sending, in this order and
  // never back (flow.ts, `BAR_STAGES`): each says what is under way now.
  sending: (tip: string) => `Sending ${tip}`,
  opening: 'Opening your account',
  openingSlow: 'Still opening. You can keep reading.',
  // The account is open, or was before this tip.
  money: 'Adding your practice money',
  moneySlow: 'Still adding money. You can keep reading.',
  moneyReady: 'Your practice money is ready',

  notNow: 'Not now',

  // When the account or the gift did not come through.
  accountFailedTitle: 'Your account did not open',
  // The first unknown outcome: Try again sends the registration once more.
  accountFailed:
    'Stellar testnet has not confirmed your account yet. Your passkey is saved. Nothing was sent.',
  // A second unknown outcome, or an expired one: Try again signs in.
  accountUnconfirmed:
    'Your account could not be confirmed. Your passkey is saved, and you can sign in with it. Nothing was sent.',
  accountsPaused:
    'New passkey accounts are paused right now. Nothing was sent.',
  // The passkey's registration ran out of time before the account opened.
  accountExpired: 'The time to open your account ran out. Nothing was sent.',
  timedOut:
    'The time to open your account ran out. Make a new passkey to try again.',
  otherAccountTitle: 'Signed in as another account',
  readerChangedTitle: 'Your tip was not sent',
  /** Whether the account is open is not known. */
  notSentTitle: 'Your tip was not sent',
  notOpenTitle: 'Your account is not open yet',
  // A sign-in is needed for another reason than the session's age; the
  // sheet adds `signInToSend` only where it offers the sign-in.
  signInAgainWhy: {
    'signed-out': 'This browser is signed out now, so your tip was not sent.',
    'no-reader':
      'Signing in did not finish on this browser, so your tip was not sent.',
    renewal:
      'It has been a while since you confirmed it’s you on this phone, so your tip was not sent.',
    back: 'Your tip was not sent while this browser was signed out.',
  },
  signInToSend: 'Sign in to send it.',
  // A press on a phone whose practice key the server renews no more on
  // this session: one passkey sign-in, then tipping goes on.
  renewalTitle: 'Confirm it’s you',
  renewal:
    'Your tip was not sent. Confirm with your passkey, then send it again.',
  confirmPasskey: 'Confirm with passkey',
  // The same, when this account's passkey cannot be named here.
  renewalSignIn: 'Your tip was not sent. Sign in, then send it again.',
  signIn: 'Sign in',
  readyTitle: 'Your account is ready',
  refused: {
    'key-unprotected': TAB_KEY_PROTECTION.refusedDetail,
    empty: 'Practice money has run out for now, so the tip was not sent.',
    'account-failed':
      'Stellar testnet could not open your account, so the tip was not sent. Your passkey is saved.',
    'account-fee':
      'Stellar testnet fees are higher than Quilltip can pay right now, so your account did not open and the tip was not sent. Your passkey is saved.',
    fee: 'Stellar testnet fees are higher than Quilltip can pay right now, so the tip was not sent.',
    'not-open':
      'Stellar testnet has not opened your account yet, so the tip was not sent. Your passkey is saved.',
    'not-passkey':
      'Practice money is not available for this account, so the tip was not sent.',
    'sign-in-again': confirmForTip,
    'retry-later':
      'Practice money could not be checked right now, so the tip was not sent.',
    refused:
      'Practice money could not be given to your account, so the tip was not sent.',
    'account-in-use':
      'Practice money is not available for this account, so the tip was not sent.',
    'run-out': "Today's practice money has run out, so the tip was not sent.",
    'connection-limit': `${CONNECTION_LIMIT}.`,
    'had-today':
      "This account already had today's practice money, so the tip was not sent.",
    network: 'Stellar testnet did not answer, so the tip was not sent.',
    'phones-today':
      'Practice money works on two new phones a day, and this is the third today, so the tip was not sent.',
    paused: 'Practice money is paused right now, so the tip was not sent.',
    device:
      'This browser cannot tip with practice money, so the tip was not sent.',
    unanswered: 'There was no answer in time, so the tip was not sent.',
    'other-account': 'You signed in as another account. Nothing was sent.',
    // Another tab signed someone else in on this browser.
    'reader-changed':
      'This browser is now signed in to another account, so your tip was not sent.',
    'rate-limited': 'Too many tries just now, so the tip was not sent.',
    price:
      'Dollar amounts are not available right now, so the tip was not sent.',
    elsewhere:
      "This account's practice money is ready on another phone, so the tip was not sent.",
    // A saved tip's own, in its words (shell/savedTipWords.ts).
    ...savedWords.refused,
  } satisfies Record<Refusal, string>,
  /** The same, with when this connection has room again, in the reader's own
   * time. */
  connectionLimitUntil: (at: number) => {
    const reset = new Date(at)
    if (!Number.isFinite(reset.getTime())) return `${CONNECTION_LIMIT}.`
    const time = reset.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    })
    const day = reset.toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
    })
    return `${CONNECTION_LIMIT}, or here after ${time} on ${day}.`
  },
  comesTomorrow: 'Practice money comes again tomorrow.',
  worksTomorrow: 'It works on this phone tomorrow.',
  tryTip: (tip: string) => `Try again: tip ${tip}`,

  // A phone that never had the practice money's key gets it with no prompt,
  // said once, when it becomes live: after a sign-in, above the dock; for a
  // reader already signed in, with the Sent result of the press that
  // brought it. A renewal says nothing.
  practiceHere:
    'You are signed in. Your practice money is ready to tip on this phone.',
  practiceReady: 'Your practice money is ready to tip on this phone.',
} as const
