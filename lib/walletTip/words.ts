/**
 * The words of Tip from wallet. The reader never sees "contract", "intent",
 * "client reference" or "observer": their wallet, the writer, the line,
 * testnet.
 */
import { TESTNET_NOTE_SHORT } from '@/system/components/TestnetNote'

/** The action on the tip bar, for the article. */
export const ACTION = 'Tip $1 from wallet'
/** The action with a line chosen, in the words of the button beside it
 * ("Tip this line $1"), short enough to stay whole on a 320 wide phone in a
 * wide font. */
export const ACTION_LINE = 'Tip line $1 from wallet'
/** The action while this browser has a wallet tip being checked. */
export const ACTION_PENDING = 'Wallet tip: checking'

export function sheetTitle(line: boolean): string {
  return line ? 'Tip this line from your wallet' : 'Tip from your wallet'
}

/** The figure, always with the network it is on. */
export function amountLine(display: string, xlm: string | null): string {
  return xlm ? `${display} · ${xlm} testnet XLM` : `${display} in testnet XLM`
}

export const TESTNET = TESTNET_NOTE_SHORT

export const WORDS = {
  choose: 'Choose your wallet',
  chooseNote:
    'Your wallet pays the writer directly, with one approval. No Quilltip account needed.',
  connecting: 'Connecting your wallet.',
  preparing: 'Getting the tip ready.',
  approve: 'Approve the tip in your wallet.',
  approveFine:
    'Your wallet shows the exact amount and the network fee it pays.',
  sending: 'Sending',
  sendingFine:
    'Stellar testnet is confirming it. You can keep reading; it says Sent once it is confirmed.',
  waiting: 'Checking whether your wallet sent it.',
  waitingFine:
    'If your wallet did not send it, nothing is charged and it clears in a few minutes.',
  sent: (name: string) => `Sent. ${name} received your tip.`,
  sentFine: 'Paid on Stellar testnet: 97.5% to the writer, 2.5% to Quilltip.',
  cancelled: 'You cancelled in your wallet. Nothing was sent.',
  notSent: 'Nothing was sent.',
  review:
    'Your wallet sent a payment we could not match exactly. We are looking into it; do not send it again.',
  paidElsewhere:
    'Your tip was paid to a different address from the one shown. We are looking into it.',
  tryAgain: 'Try again',
  done: 'Done',
  noWallet:
    'A Stellar wallet on testnet pays this tip. You need one to use it.',
  noWalletAsk: 'No wallet on this phone?',
  noWalletHeading: 'No wallet yet',
  whatIsAWallet:
    'A Stellar wallet is an app or website that holds your XLM and approves each payment you make.',
  webWallets: 'These open in a new window, with nothing to install:',
  noWebWallets: 'No wallet opens in this browser.',
  // The tip without a wallet: the first tip's own sentences and button
  // (components/newcomer/words.ts), so both places say the same.
  passkeyCancelled: 'No passkey was made. Nothing was sent.',
  back: 'Back',
  unavailable: 'Tips from a wallet are not available for this article now.',
  ownArticle: 'This is your article.',
  ownAddress:
    'Your wallet receives this article’s tips. Choose another wallet.',
  busy: 'Too many tips just now. Wait a moment, then try again.',
  offline: 'You are offline. Nothing was sent.',
  failed: 'The tip did not go through. Nothing was sent.',
  unconfirmed:
    'We could not confirm this tip in time. If your wallet sent it, the writer still receives it. You can tip again now.',
  viewTx: 'View on Stellar testnet',
} as const

/** A server refusal before anything was signed, in the reader's words. */
export function refusalWords(code: string | null): string {
  switch (code) {
    case 'SELF_TIP':
      return WORDS.ownAddress
    case 'RATE_LIMITED':
      return WORDS.busy
    case 'PAUSED':
      return 'Tipping is paused on Stellar testnet. Nothing was sent.'
    case 'PRICE_UNAVAILABLE':
      return 'The XLM price is not available right now. Nothing was sent.'
    case 'PAYOUT_ADDRESS_CHANGED':
    case 'ARTICLE_NOT_REGISTERED':
    case 'ARTICLE_NOT_FOUND':
    case 'WALLET_TIPS_OFF':
      return WORDS.unavailable
    case 'HIGHLIGHT_INVALID':
      return 'This line could not be matched to the article. Nothing was sent.'
    default:
      return WORDS.failed
  }
}
