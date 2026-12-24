import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * Testnet practice money (`convex/practice.ts`): each grant from the practice
 * treasury, and what the treasury gave per UTC day. Spread into
 * `convex/schema.ts`.
 */
export const practiceTables = {
  // Transient, UTC-day only. No network value on the account or grant.
  practiceFirstConnections: defineTable({
    day: v.string(),
    caller: v.string(),
    reservedStroops: v.string(),
  }).index('by_day_caller', ['day', 'caller']),
  practiceFirstCharges: defineTable({
    day: v.string(),
    grantId: v.id('practiceGrants'),
    connectionId: v.id('practiceFirstConnections'),
    /** Only this press may retry a refunded gift, even if its hold was late. */
    requestId: v.optional(v.string()),
    /** Once known, only this signed hold may ask again without a page. */
    retryFor: v.optional(v.id('firstTipHolds')),
  })
    .index('by_grant', ['grantId'])
    .index('by_day', ['day']),

  practiceGrants: defineTable({
    userId: v.id('users'),
    /** The reader's passkey account (contract address). */
    reader: v.string(),
    /**
     * `session`: the first gift with a device key capped at the gift;
     * `gift`: practice money again, raising the live granted key's cap, or
     * with a new granted key when none is live;
     * `key`: a new granted key for the unspent gift, with no money (a new
     * phone, or a key that ended).
     */
    kind: v.union(v.literal('session'), v.literal('gift'), v.literal('key')),
    /** Base units of XLM sent (0 when the gift's tokens already covered it). */
    amount: v.string(),
    /**
     * Fee stroops committed against the day's fee budget for this grant:
     * the grant fee cap plus the inclusion fee, for every grant that signs.
     * Unset on a grant that sends nothing and on grants from before the
     * field.
     */
    feeStroops: v.optional(v.string()),
    /** Practice money in US cents this grant gives (`session` and `gift`). */
    cents: v.optional(v.number()),
    /** The device key the reader's browser made, when the grant makes a key. */
    devicePublicKey: v.optional(v.string()),
    /** The granted key: made by the grant, or raised by a gift. */
    keyId: v.optional(v.number()),
    /** A new granted key's last ledger, set after the reservation. */
    validUntil: v.optional(v.number()),
    /** `key` grants: the ended granted key this one renews (renewed once). */
    replaces: v.optional(v.number()),
    /**
     * Reserved before the reader's passkey account was deployed: sent by
     * `practice.sendWhenDeployed`, beside the deploy or after it. At most `UNDEPLOYED_RESERVATIONS` are
     * pending at once.
     */
    beforeDeploy: v.optional(v.boolean()),
    /**
     * The session that consented to a new device key (with `credentialId`).
     * The send is refused if it is gone by then: the reader signed out, so
     * the device key in that browser is gone too.
     */
    sessionId: v.optional(v.id('authSessions')),
    /**
     * A grant that registers a new device key (other than a proven
     * renewal): the credential id of the passkey that controls `reader`
     * and made the caller's session (`practiceStore.reserve`).
     */
    credentialId: v.optional(v.string()),
    /** `YYYY-MM-DD`, UTC: the day whose budget the grant counts against. */
    day: v.string(),
    /**
     * `pending`: limits passed; once signed, `txHash` and `maxTime` are
     * stored before the send and the reconciler closes it from the network's
     * answer. `sent` and `failed` are final.
     */
    status: v.union(
      v.literal('pending'),
      v.literal('sent'),
      v.literal('failed')
    ),
    txHash: v.optional(v.string()),
    /** The signed transaction's upper time bound (Unix seconds). */
    maxTime: v.optional(v.number()),
    /** When it was signed (Unix seconds): the earliest it can land. */
    signedAt: v.optional(v.number()),
    /**
     * The run that may sign it (`practiceStore.claimToSign`), and when it
     * claimed it (ms). Two runs can work on a grant made before its
     * account's deploy: only the claiming run signs. A claim older than
     * `SIGN_CLAIM_TTL_MS` can be taken over.
     */
    signClaim: v.optional(v.string()),
    signClaimAt: v.optional(v.number()),
    /** The ledger it landed in, once sent. */
    ledger: v.optional(v.number()),
    error: v.optional(v.string()),
    /**
     * When the indexer saw this grant's event on chain (`SessionGranted` or
     * `GiftGranted` with the same transaction). A `sent` grant without it
     * after `INDEX_WAIT_MS`, and not acknowledged, is an alert.
     */
    indexedAt: v.optional(v.number()),
    /**
     * The grant event this grant publishes on chain, set at the
     * reservation: `gift_granted` when it raises a live granted key,
     * otherwise `session_granted` (a first grant, or a new granted key from
     * `grant_gift`).
     */
    expectedEvent: v.optional(
      v.union(v.literal('session_granted'), v.literal('gift_granted'))
    ),
    /**
     * When an operator closed this grant's never-indexed alert by hand
     * (`practiceStore.acknowledgeAlerts`), with `alertNote`.
     */
    alertAcknowledgedAt: v.optional(v.number()),
    alertNote: v.optional(v.string()),
    /**
     * When an operator closed this pending grant past its time bound with
     * an unknown outcome (`practiceStore.closeStuckGrant`), with
     * `alertNote`. Its tokens count as landed for the next top-up.
     */
    closedUnknownAt: v.optional(v.number()),
    /**
     * A first grant closed as unknown whose start the Tab later proved: a
     * retried first grant was refused with `GrantAccountInUse` (the account
     * already had a grant), so this one landed. From then on its reader
     * counts as started (`practiceStore.recordStartProven`).
     */
    startProvenAt: v.optional(v.number()),
    /** The saved first tip this first gift is for (`convex/savedTips.ts`). */
    savedTipId: v.optional(v.id('savedTips')),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId', 'createdAt'])
    .index('by_reader', ['reader'])
    .index('by_tx_hash', ['txHash'])
    .index('by_day_status', ['day', 'status'])
    .index('by_status_updated', ['status', 'updatedAt'])
    .index('by_status_indexed', [
      'status',
      'indexedAt',
      'alertAcknowledgedAt',
      'updatedAt',
    ]),

  /**
   * The fresh value a gift key renewal signs (`lib/balance/renewal.ts`):
   * one per user, replaced by the next, used once.
   */
  practiceChallenges: defineTable({
    userId: v.id('users'),
    /** 32 bytes, lowercase hex. */
    nonce: v.string(),
    expiresAt: v.number(),
  }).index('by_user', ['userId']),

  /**
   * A new passkey account's first ask for practice money, marked once
   * (`practiceStore.markFirstAsk`): only that ask reads the treasury beside
   * its reservation. One row per account address.
   */
  practiceFirstAsks: defineTable({
    reader: v.string(),
    userId: v.id('users'),
    at: v.number(),
  }).index('by_reader', ['reader']),

  /**
   * Practice money the treasury committed in all (base units): one row,
   * `scope` `all`. Pending and sent grants count; a failed one is returned.
   */
  practiceTotals: defineTable({
    scope: v.literal('all'),
    givenStroops: v.string(),
  }).index('by_scope', ['scope']),

  /**
   * A grant event on chain with no matching `practiceGrants` row (no row
   * with its transaction, or one with another reader, kind or amount). Each
   * one stops practice money (readiness `unexplained_grant`, and `reserve`
   * refuses) until an operator acknowledges it.
   */
  practiceUnexplained: defineTable({
    eventId: v.string(),
    txHash: v.string(),
    event: v.string(),
    funder: v.string(),
    reader: v.string(),
    amount: v.string(),
    ledger: v.number(),
    /** Why it did not match: `no_record`, `reader`, `kind` or `amount`. */
    reason: v.string(),
    seenAt: v.number(),
    acknowledgedAt: v.optional(v.number()),
    note: v.optional(v.string()),
  })
    .index('by_event', ['eventId'])
    .index('by_acknowledged', ['acknowledgedAt']),

  /**
   * A reader's practice money in US cents, the figure the reader sees:
   * cents from confirmed grants, and cents of granted-key tips that are
   * accepted, settled, or the paid part of one not paid in full. Cents are on
   * the 1/10,000-cent grid of `roundCents`.
   */
  practiceCents: defineTable({
    userId: v.id('users'),
    grantedCents: v.number(),
    spentCents: v.number(),
    updatedAt: v.number(),
  }).index('by_user', ['userId']),

  /** Practice money the treasury committed per UTC day (base units). */
  practiceDays: defineTable({
    day: v.string(),
    givenStroops: v.string(),
    /** Grant fees committed this UTC day (`PRACTICE_DAILY_FEE_BUDGET_STROOPS`). */
    feeStroops: v.optional(v.string()),
    /** The part of `feeStroops` committed by later grants (`gift` and `key`). */
    laterFeeStroops: v.optional(v.string()),
    /** The parts of `givenStroops` and `feeStroops` for saved first tips. */
    savedStroops: v.optional(v.string()),
    savedFeeStroops: v.optional(v.string()),
  }).index('by_day', ['day']),
}
