import { defineTable } from 'convex/server'
import { v } from 'convex/values'
import { highlightValidator } from '../lib/chain/tipArgs'

/** Why a saved first tip ended with nothing sent (`lib/chain/savedTip.ts`). */
export const savedEndReason = v.union(
  v.literal('expired'),
  v.literal('signed-out'),
  v.literal('stopped'),
  v.literal('dropped'),
  v.literal('article-gone'),
  v.literal('text-changed'),
  v.literal('payout-changed'),
  v.literal('price'),
  v.literal('reset'),
  v.literal('account'),
  v.literal('other')
)

/**
 * A newcomer's first tip, signed while the network costs more than Quilltip
 * pays for a first gift, and kept for at most seven days until it costs less
 * (`convex/savedTips.ts`). Spread into `convex/schema.ts`.
 *
 * A saved tip is not a tip yet: it has no `tips` row, no count, no writer
 * screen and no settlement candidate until `submitTabTip` accepts it.
 */
export const savedTipTables = {
  savedTips: defineTable({
    userId: v.id('users'),
    /** The press's request id: one press, one tip, everywhere. */
    requestId: v.string(),
    /**
     * `unsigned`: the receipt is fixed, no signature yet; `saved`: signed,
     * waiting for the network; `sent`: accepted by `submitTabTip`; `ended`:
     * never sent, whatever happens later (`reason`).
     */
    status: v.union(
      v.literal('unsigned'),
      v.literal('saved'),
      v.literal('sent'),
      v.literal('ended')
    ),
    /** The device key the voucher is signed with: key 0 of a fresh account. */
    devicePublicKey: v.string(),
    /** The reader's passkey account (contract address) the voucher names. */
    reader: v.string(),
    network: v.union(v.literal('TESTNET'), v.literal('MAINNET')),
    chainEpoch: v.string(),
    tabContractId: v.string(),
    articleId: v.id('articles'),
    /** As they read when the tip was saved: shown when the article is gone. */
    articleTitle: v.string(),
    writerName: v.string(),
    writerAddress: v.string(),
    amountCents: v.number(),
    /** Base units at the price of the day it was saved. Never another amount. */
    amount: v.string(),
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
    /** The article's own text when saved: its last change and its hash. */
    articleUpdatedAt: v.number(),
    textHash: v.string(),
    /** The browser session that saved and signed it, and its passkey. */
    sessionId: v.id('authSessions'),
    credentialId: v.string(),
    /** The first gift asked for this tip, unless that one failed. */
    grantId: v.optional(v.id('practiceGrants')),
    /**
     * The voucher signature (hex), only while `saved`: every end, sent or
     * not, deletes it in the same write.
     */
    signature: v.optional(v.string()),
    signedAt: v.optional(v.number()),
    /** The end of its life: ten minutes to sign, then seven days. */
    expiresAt: v.number(),
    /** When it is looked at next: `expiresAt` while `unsigned`. */
    nextTryAt: v.number(),
    /** Tries that had to wait, for the time between two of them. */
    tries: v.number(),
    /** Why the last try had to wait (a code, for an operator). */
    lastWait: v.optional(v.string()),
    /** A run works on it until then: one run at a time, for all tips. */
    runningUntil: v.optional(v.number()),
    reason: v.optional(savedEndReason),
    endedAt: v.optional(v.number()),
    /** Set at acceptance. */
    tipRowId: v.optional(v.union(v.id('tips'), v.id('highlightTips'))),
    receiptId: v.optional(v.id('tabReceipts')),
    sentAt: v.optional(v.number()),
    /** The reader read how it ended: it is not shown again. */
    seenAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_request', ['requestId'])
    .index('by_user_created', ['userId', 'createdAt'])
    .index('by_status_try', ['status', 'nextTryAt']),
}
