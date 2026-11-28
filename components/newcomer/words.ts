/**
 * Every sentence of a newcomer's first tip, in one place. Amounts come in
 * as the money layer wrote them ("$1", "$5"); nothing here formats money.
 * The one testnet sentence appears only on the start sheet.
 */
import type { GiftRefusal } from './services'

/** Why the account is ready but the tip was not sent. */
export type Refusal = GiftRefusal | 'device'

export const words = {
  to: (writer: string) => `to ${writer}`,

  // The start sheet.
  notice: (gift: string, tip: string) =>
    [
      'A passkey gives you a Quilltip account and ',
      `${gift} of practice money`,
      `. This ${tip} comes out of it, and the rest is ready to tip from this phone.`,
    ] as const,
  noticeTwoStep: (gift: string) =>
    [
      'A passkey gives you a Quilltip account and ',
      `${gift} of practice money`,
      ' to tip with.',
    ] as const,
  create: (tip: string) => `Create a passkey and tip ${tip}`,
  overLimit: (limit: string) => `A first tip can be up to ${limit}.`,
  changeAmount: 'Change the amount',
  createOnly: 'Create a passkey',
  waitingForPasskey: 'Waiting for your passkey',
  haveAccount: 'I have an account',
  wallet: 'Use a Stellar wallet instead',
  fine: 'Quilltip runs on Stellar testnet. Tips are practice money. By continuing you agree to the ',
  terms: 'Terms',

  // Back on the start sheet, under the primary.
  cancelled: 'No passkey was made. Nothing was sent.',
  // Notes sit above the primary and take no space until they have words.
  createFailed: 'That did not work. Nothing was sent.',
  exists: 'This phone has a passkey. Nothing was sent.',
  offline: 'You are offline. Nothing was sent.',
  otherTabLead: 'Your account is opening in another tab.',
  otherTabRest: ' Nothing is sent from this one.',
  stillOpeningLead: 'Your account is still opening.',
  stillOpeningRest: ' Nothing is sent from this press.',
  keepReading: 'Keep reading',
  useEmail: 'Use email instead',
  tryAgain: 'Try again',

  // No passkey in this browser.
  inAppLead: "This app's browser cannot make a passkey.",
  inAppRest: ' Your browser opens on this same line.',
  openInBrowser: 'Open in your browser',
  copyLink: 'Copy link',
  linkCopied: 'Link copied. Paste it in your browser.',
  oldLead: 'This browser cannot make a passkey.',
  oldRest:
    ' You can create an account with email, and add money from a Stellar wallet.',
  createWithEmail: 'Create an account with email',

  // No practice money before the press.
  noGiftLead: 'Practice money is not available right now.',
  noGiftRest:
    ' You can create an account with email, and add money from a Stellar wallet.',
  createAccountOnly: 'Create a passkey',

  // On the bar while the account opens (the tip is taken, not sent).
  sending: (tip: string) => `Sending ${tip}`,
  opening: 'Opening your account',
  slow: 'Still sending. You can keep reading.',

  // The two-step path's second screen.
  haveFigureLead: (gift: string) => gift,
  haveOnItsWay: 'of practice money, on its way to you',
  haveYours: 'of practice money, yours to tip with',
  approves: 'Your passkey approves:',
  approveTip: (tip: string, writerFirst: string, line: boolean) =>
    [`${tip} to ${writerFirst}`, line ? ' for this line' : ''] as const,
  approveGift: (gift: string) => ['Your ', gift, ' into your balance'] as const,
  gettingReady: (gift: string) => `Getting your ${gift} ready`,
  slower: 'Stellar testnet is slower than usual',
  tipThisLine: (tip: string) => `Tip this line ${tip}`,
  tipWriter: (writerFirst: string, tip: string) => `Tip ${writerFirst} ${tip}`,
  notNow: 'Not now',
  nothingSentTitle: 'Nothing was sent',
  giftWaits: (gift: string) => `Your ${gift} waits in your account.`,
  giftWaitsLater: (gift: string) =>
    `Your ${gift} waits in your account. Tip again when you like.`,

  // When the account or the gift did not come through.
  accountFailedTitle: 'Your account did not open',
  accountFailed:
    'Your passkey is saved. Stellar testnet did not confirm the account, and nothing was sent. Try again in a moment.',
  readyTitle: 'Your account is ready',
  refused: {
    'run-out': "Today's practice money has run out, so the tip was not sent.",
    'had-today':
      "This account already had today's practice money, so the tip was not sent.",
    network: 'Stellar testnet did not answer, so the tip was not sent.',
    paused: 'Practice money is paused right now, so the tip was not sent.',
    device:
      'This browser cannot keep a key for tips, which some private windows do, so the tip was not sent.',
    elsewhere:
      "This account's practice money is ready on another phone, so the tip was not sent.",
  } satisfies Record<Refusal, string>,
  comesTomorrow: 'Practice money comes again tomorrow.',
  addMoney: 'Add money',
  comeBackTomorrow: 'Come back tomorrow',
  comeBackLater: 'Come back later',
  tryTip: (tip: string) => `Try again: tip ${tip}`,

  // A signed-in reader on a new phone. Practice money: the gift's key comes
  // with no prompt, said once above the dock after the sign-in.
  practiceHere:
    'You are signed in. Your practice money is ready to tip on this phone.',
  // Money the reader added: one approval.
  phoneTitle: 'Tip from this phone',
  phoneBody: 'Approve once to tip money you added from this phone too.',
  approveAndTip: (tip: string) => `Approve and tip ${tip}`,
  renewTitle: 'Renew practice money on this phone',
  renewBody: (ended: string, left: string) =>
    `This phone's approval for your practice money ended on ${ended}. ${left} is left.`,
  renewItem: (until: string) =>
    [
      'Tips from your practice money on this phone, with no approval each time, until ',
      until,
    ] as const,
  renewNothingSent: 'Nothing is sent until you tap Tip again.',
  renew: 'Renew',
  phoneCancelled: 'Nothing was approved. Nothing was sent.',
  phoneNetwork: 'Stellar testnet did not answer. Nothing was sent.',
} as const
