/**
 * The kit is testnet-only while the network guard refuses mainnet, so the
 * copy names Stellar testnet directly. A mainnet launch is a reviewed copy
 * change, not a flag.
 *
 * A module with no imports: the article tip button shows the label before
 * the payment kit loads, so the label must not bring the kit's copy with it
 * (#691). `payment-states.ts` re-exports both strings.
 */
export const TESTNET_LABEL = 'Stellar testnet'
export const TESTNET_LABEL_DETAIL = 'Practice funds only'
