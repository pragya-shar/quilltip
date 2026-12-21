import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { highlightValidator } from '../lib/chain/tipArgs'

/**
 * A newcomer's first tab tip, signed before the practice money lands and
 * kept by Quilltip until it can be accepted (`convex/firstTips.ts`). Spread
 * into `convex/schema.ts`.
 *
 * A hold is invisible to the rest of the product: it has no `tips` row, no
 * count, no writer screen and no settlement candidate until `submitTabTip`
 * accepts it.
 */
export const firstTipTables = {
  firstTipHolds: defineTable({
    userId: v.id('users'),
    /** The press's request id: one press, one tip, everywhere. */
    requestId: v.string(),
    /**
     * `unsigned`: the receipt is fixed, no signature yet; `held`: signed
     * with the device key, waiting for the gift; `accepted`: accepted by
     * `submitTabTip`; `failed`: never accepted, whatever lands later.
     */
    status: v.union(
      v.literal('unsigned'),
      v.literal('held'),
      v.literal('accepted'),
      v.literal('failed')
    ),
    /** The device key the voucher is signed with: key 0 of a fresh account. */
    devicePublicKey: v.string(),
    /** The reader's passkey account (contract address) the voucher names. */
    reader: v.string(),
    network: v.union(v.literal('TESTNET'), v.literal('MAINNET')),
    chainEpoch: v.string(),
    tabContractId: v.string(),
    articleId: v.id('articles'),
    writerAddress: v.string(),
    amountCents: v.number(),
    /** Base units at the hold's price. */
    amount: v.string(),
    /** The price the tip is fixed at (`xlmPriceCache` at the hold). */
    priceUsd: v.number(),
    priceSource: v.string(),
    priceFetchedAt: v.number(),
    /** The receipt's own fields; seq 1 and cumulative 0 always. */
    clientRef: v.string(),
    contentHash: v.string(),
    articleKey: v.string(),
    highlightId: v.union(v.string(), v.null()),
    /** The passage as the page sent it, for the acceptance's prepare. */
    highlight: v.optional(v.union(highlightValidator, v.null())),
    /**
     * The passkey session the hold was made from: a gift the node did not
     * queue is asked again under it while the hold lives.
     */
    sessionId: v.optional(v.id('authSessions')),
    /** How many times Quilltip asked again for that gift (`HOLD_GIFT_ASKS`). */
    giftAsks: v.optional(v.number()),
    /** The voucher signature (hex), once `held`. */
    signature: v.optional(v.string()),
    /** UTC `YYYY-MM-DD` of the hold, for the daily limit. */
    day: v.string(),
    /** A hold not accepted by then fails. */
    expiresAt: v.number(),
    /** Why the hold failed (a code). */
    failure: v.optional(v.string()),
    /** Set at acceptance. */
    tipRowId: v.optional(v.union(v.id('tips'), v.id('highlightTips'))),
    receiptId: v.optional(v.id('tabReceipts')),
    createdAt: v.number(),
    signedAt: v.optional(v.number()),
    acceptedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index('by_request', ['requestId'])
    .index('by_user_created', ['userId', 'createdAt'])
    .index('by_accepted_choice', [
      'userId',
      'articleId',
      'amountCents',
      'status',
      'expiresAt',
    ]),
}
