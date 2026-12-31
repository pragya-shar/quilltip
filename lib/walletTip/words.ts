/**
 * The words of Tip from wallet. The reader never sees "contract", "intent",
 * "client reference" or "observer": their wallet, who is paid by name, the
 * line, testnet.
 */
import { TESTNET_NOTE_SHORT } from '@/system/components/TestnetNote'

/** The action on the tip bar, for the article or a chosen line: who is paid
 * is on the button before the wallet is asked. "Tip Deniz $1 from wallet",
 * over two lines where one is too short. */
export const action = (writer: string) => `Tip ${writer}`
export const ACTION_FROM = 'from wallet'
/** The same, as the second way in beside a newcomer's one button. */
export const QUIET = 'Use a wallet'

/** The figure, always with the network it is on. */
export function amountLine(display: string): string {
  return `${display} in testnet XLM`
}

export const TESTNET = TESTNET_NOTE_SHORT

/** Who is paid is on the button and in the sheet, and is Quilltip for a text
 * it put up itself: no sentence here calls them "the writer". */
export const WORDS = {
  choose: 'Choose your wallet',
  chooseNote:
    'Your wallet pays directly, with one approval. No Quilltip account needed.',
  noWalletHeading: 'No wallet yet',
  whatIsAWallet:
    'A Stellar wallet is an app or website that holds your XLM and approves each payment you make.',
  webWallets: 'These open in a new window, with nothing to install:',
  noWebWallets: 'No wallet opens in this browser.',
  // The tip without a wallet: the first tip's own sentences and button
  // (components/newcomer/words.ts), so both places say the same.
  passkeyCancelled: 'No passkey was made. Nothing was sent.',
  back: 'Back',
  /** The bar's button, from the press to the end. */
  opening: 'Opening your wallet',
  approve: 'Approve in your wallet',
  sending: 'On its way',
  /** Prepared, and no send seen: a reload while the wallet was open. */
  waiting: 'Checking your wallet',
  /** This browser's open tip is for another article. */
  elsewhere: 'Checking your last tip',
  cancelled: 'You cancelled in your wallet. Nothing was sent.',
  notSent: 'Nothing was sent.',
  /** A payment that needs a person's review: the only case that says so. */
  review:
    'Your wallet sent a payment we could not match exactly. We are looking into it; do not send it again.',
  /** The writer changed their wallet while the tip was on its way: paid in
   * full to the new one, and nobody reviews it (history: "Sent to updated
   * address"). */
  paidElsewhere: 'Your tip was paid to the updated address.',
  tryAgain: 'Try again',
  anotherWallet: 'Choose another wallet',
  keepReading: 'Keep reading',
  unloaded:
    'Tipping from a wallet did not load. Check your connection. Nothing was sent.',
  unavailable:
    'Tips from a wallet are not available for this article now. Nothing was sent.',
  paused: 'Tipping is paused on Stellar testnet. Nothing was sent.',
  lineLost: 'This line could not be matched to the article. Nothing was sent.',
  ownAddress:
    'Your wallet receives this article’s tips, so it cannot send one. Nothing was sent.',
  busy: 'Too many tips just now. Wait a moment. Nothing was sent.',
  offline: 'You are offline. Nothing was sent.',
  failed: 'The tip did not go through. Nothing was sent.',
  /** Sent, and it paid nobody. The network keeps the fee of a transaction
   * that it ran and that failed. */
  failedAfterSend:
    'The tip did not go through. Your wallet may have paid a network fee.',
  /** Nobody heard how it ended. No promise either way: it may have been paid,
   * and the reader's wallet is what can say so. */
  unconfirmed:
    'We couldn’t confirm this tip. Check your wallet before tipping again.',
  /** The same where the page cannot say which tip it was: after a reload, on
   * another article, beside another line. */
  unconfirmedLast:
    'We couldn’t confirm your last wallet tip. Check your wallet before tipping again.',
  /** Beside a visitor's tip that is under way, while no result is known: a
   * sign-in is one tap away, and after it nobody is told how the tip ended. */
  checkFirst: 'Check your wallet before tipping again.',
} as const

/** The one thing that helps after a tip that ended without being sent, or
 * that must not be sent again. */
export type WalletTipWay = 'again' | 'another' | 'leave'

const LEAVES: readonly string[] = [
  WORDS.unavailable,
  WORDS.paused,
  WORDS.lineLost,
  WORDS.review,
  WORDS.paidElsewhere,
  // It may have been paid: no second one is offered as the way on.
  WORDS.unconfirmed,
  WORDS.unconfirmedLast,
]

export function wayAfter(words: string): WalletTipWay {
  if (words === WORDS.ownAddress) return 'another'
  return LEAVES.includes(words) ? 'leave' : 'again'
}

/** A server refusal before anything was signed, in the reader's words. */
export function refusalWords(code: string | null): string {
  switch (code) {
    case 'SELF_TIP':
      return WORDS.ownAddress
    case 'RATE_LIMITED':
      return WORDS.busy
    case 'PAUSED':
      return WORDS.paused
    case 'PRICE_UNAVAILABLE':
      return 'The XLM price is not available right now. Nothing was sent.'
    case 'PAYOUT_ADDRESS_CHANGED':
    case 'ARTICLE_NOT_REGISTERED':
    case 'ARTICLE_NOT_FOUND':
    case 'WALLET_TIPS_OFF':
      return WORDS.unavailable
    case 'HIGHLIGHT_INVALID':
      return WORDS.lineLost
    default:
      return WORDS.failed
  }
}
