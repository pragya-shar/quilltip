import { QUICK_TIPS_KEY_REFUSED } from './words'

/**
 * The server's refusals of a balance request, in the reader's words. The
 * server's own message is never shown: it names the ledger, the tab and the
 * contract, which readers never see. Each sentence says what to do; the
 * failure view adds "No money was sent."
 */
const REFUSAL_WORDS: Record<string, string> = {
  // The indexer is behind, missing or reset.
  TAB_CHAIN_STATE_UNKNOWN:
    'Quilltip is catching up with Stellar testnet. Try again in a minute.',
  TAB_ACCOUNT_OTHER_USER:
    'This wallet’s balance belongs to another Quilltip account.',
  TAB_READER_CHANGED:
    'Your account or its linked wallet has changed. Open your balance again.',
  TAB_READER_UNVERIFIED: 'Link your wallet to your Quilltip account first.',
  TAB_KEY_UNKNOWN:
    'Quilltip does not list this approval yet. Try again in a minute.',
  TAB_KEY_UNPROTECTED: QUICK_TIPS_KEY_REFUSED,
  TAB_KEY_ALREADY_REGISTERED:
    'This device’s approval is already on Stellar testnet. Quick tips turn on by themselves when Quilltip lists it.',
  INVALID_PREPARE: 'Quilltip could not prepare this.',
  // The server's price is older than a tip's, by its own clock.
  TAB_PRICE_UNAVAILABLE:
    'Dollar amounts are not available right now. Try again in a few minutes.',
  // The readiness gate: Quilltip's own settlement is not ready.
  TAB_NOT_READY: 'Adding money is not available right now.',
  TAB_CONFIG_INVALID: 'Adding money is not available right now.',
  CHAIN_CONFIG_INVALID: 'Adding money is not available right now.',
  CHAIN_CONFIG_MISSING: 'Adding money is not available right now.',
  CHAIN_V2_DISABLED: 'Adding money is not available right now.',
}

/** The codes with words of their own. An unknown code gets the generic line. */
export const ADD_MONEY_REFUSAL_CODES: readonly string[] =
  Object.keys(REFUSAL_WORDS)

export function refusalWords(code: string): string {
  return REFUSAL_WORDS[code] ?? 'Quilltip could not prepare this.'
}
