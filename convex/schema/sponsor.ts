import { defineTable } from 'convex/server'
import { v } from 'convex/values'

// Fixed slots for two independent reads. Only canonical transaction hashes
// and operation event IDs are retained, never envelopes or credentials.
export const fundingRead = v.object({
  checkedAt: v.number(),
  txHash: v.string(),
  eventId: v.optional(v.string()),
  otherTxHash: v.optional(v.string()),
  otherEventId: v.optional(v.string()),
})

// Most significant difference first.
export const fundingAuthorization = v.union(
  v.literal('reviewed'),
  v.literal('different-nonce'),
  v.literal('different-expiry'),
  v.literal('different-credentials')
)

export const fundingReceipt = v.object({
  companionEventId: v.string(),
  depositEventId: v.string(),
  keyId: v.union(v.number(), v.null()),
  keyEventId: v.union(v.string(), v.null()),
  cancellationEventId: v.union(v.string(), v.null()),
})

export const fundingParkReason = v.union(
  v.literal('damaged'),
  v.literal('overflow'),
  v.literal('conflict'),
  v.literal('epoch'),
  v.literal('evidence'),
  v.literal('scope')
)

export const fundingReviewReason = v.union(
  fundingParkReason,
  v.literal('overdue')
)

export const fundingDecision = v.union(
  v.literal('added'),
  v.literal('not-added'),
  v.literal('acknowledged'),
  v.literal('resume-fee')
)

const fundingHistory = v.array(
  v.object({
    at: v.number(),
    reason: fundingReviewReason,
    decision: fundingDecision,
    txHash: v.union(v.string(), v.null()),
    // An acknowledgement covers only the dispute actually seen.
    conflict: v.optional(v.boolean()),
  })
)

/**
 * The fee sponsor (`convex/sponsor.ts`): one row per sponsored call (a
 * balance call, an account deploy or an article's registration), and one fee
 * total per UTC day. Spread into `convex/schema.ts`.
 */
export const sponsorTables = {
  sponsoredCalls: defineTable({
    requestId: v.string(),
    // Only reviewed, positive funding has these fields. The sponsor envelope
    // and the reader's execution can be different transactions.
    fundingIntentId: v.optional(v.string()),
    fundingOpen: v.optional(v.boolean()),
    fundingNextCheckAt: v.optional(v.number()),
    fundingAlertedAt: v.optional(v.number()),
    fundingParked: v.optional(fundingParkReason),
    // Only for a damaged row missing the entire funding object.
    fundingDamageHistory: v.optional(fundingHistory),
    // Unsigned requests expire. A dispatched envelope keeps its place
    // until its own fee check ends, even after the deposit is credited.
    fundingCommitUntil: v.optional(v.number()),
    funding: v.optional(
      v.object({
        // Display only. The transfer and all limits use integer stroops.
        quotedCents: v.optional(v.number()),
        previousId: v.union(v.string(), v.null()),
        network: v.literal('TESTNET'),
        chainEpoch: v.string(),
        tabContractId: v.string(),
        tokenContractId: v.string(),
        parentId: v.id('passkeyCredentials'),
        binding: v.optional(
          v.object({
            sessionId: v.id('authSessions'),
            credentialId: v.string(),
            generation: v.number(),
          })
        ),
        expectedUnlock: v.number(),
        reference: v.string(),
        firstLedger: v.number(),
        lastValid: v.number(),
        releasedAt: v.optional(v.number()),
        sponsorSource: v.string(),
        sponsorLedger: v.optional(v.number()),
        // Missing means no sponsor envelope was committed for dispatch.
        // Dispatch writes 'open' atomically with its hash. 'unprovable'
        // leaves status pending and the maximum on the original day only.
        feeState: v.optional(
          v.union(
            v.literal('open'),
            v.literal('paid'),
            v.literal('absent'),
            v.literal('unprovable')
          )
        ),
        uncertain: v.optional(v.boolean()),
        conflict: v.optional(v.boolean()),
        history: v.optional(fundingHistory),
        evidence: v.optional(
          v.object({
            first: fundingRead,
            second: v.optional(fundingRead),
          })
        ),
        balanceAfter: v.optional(v.string()),
        execution: v.optional(
          v.object({
            txHash: v.string(),
            ledger: v.number(),
            authorization: v.optional(fundingAuthorization),
          })
        ),
        receipt: v.optional(fundingReceipt),
        reason: v.optional(
          v.union(
            v.literal('stopped'),
            v.literal('expired'),
            v.literal('refused'),
            v.literal('failed'),
            v.literal('unknown')
          )
        ),
      })
    ),
    /** The caller; unset for an account deploy (internal, after a verified registration). */
    userId: v.optional(v.id('users')),
    /** The caller's passkey account (a contract address); for a deploy, the new account. */
    reader: v.string(),
    call: v.union(
      v.literal('open_session'),
      v.literal('deposit'),
      v.literal('register_key'),
      v.literal('revoke_key'),
      v.literal('deploy'),
      v.literal('register_article')
    ),
    /** Stroops deposited, as a decimal string. */
    amount: v.string(),
    key: v.union(
      v.null(),
      v.object({
        publicKey: v.string(),
        validUntil: v.number(),
        spendLimit: v.string(),
      })
    ),
    keyId: v.union(v.null(), v.number()),
    /** `register_article` only: the caller's published article. */
    articleId: v.optional(v.id('articles')),
    /**
     * `register_article` only: what the call is built from, fixed at
     * reserve from the server's own anchor, and the article's submission
     * (which receives the hash before the send).
     */
    article: v.optional(
      v.object({
        chainSubmissionId: v.id('chainSubmissions'),
        coreContractId: v.string(),
        articleRef: v.string(),
        contentHash: v.string(),
        arweaveId: v.union(v.string(), v.null()),
      })
    ),
    /**
     * `reserved`: limits passed, not simulated yet. `prepared`: the auth
     * entries below are what the passkey must sign. `submitting`: claimed by
     * one submit, nothing signed yet. `pending`: signed, hash stored before
     * the send; the result is not known yet (the reconciler finishes it from
     * the network's answer). `sent` and `failed` are final.
     */
    status: v.union(
      v.literal('reserved'),
      v.literal('prepared'),
      v.literal('submitting'),
      v.literal('pending'),
      v.literal('sent'),
      v.literal('failed')
    ),
    /** Base64 auth entries as simulated, in order. */
    entries: v.array(v.string()),
    /** The latest ledger a signature may name as its expiry. */
    maxExpiration: v.number(),
    /**
     * Committed then paid, in stroops: the most the call may cost (its cap
     * plus the inclusion fee) from preparation, then the signed envelope's
     * fee, then the fee charged once the result is known.
     */
    feeStroops: v.string(),
    txHash: v.optional(v.string()),
    /** The signed transaction's upper time bound (Unix seconds). */
    maxTime: v.optional(v.number()),
    /** When the envelope was signed (Unix seconds): the earliest it can land. */
    signedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    /** The UTC day (`YYYY-MM-DD`) whose budget the request counts against. */
    day: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_request', ['requestId'])
    .index('by_owner_funding_intent', ['userId', 'fundingIntentId'])
    .index('by_reader_funding_open', [
      'reader',
      'fundingOpen',
      'userId',
      'funding.parentId',
      'funding.network',
      'funding.chainEpoch',
      'funding.tabContractId',
      'funding.tokenContractId',
    ])
    .index('by_reader_funding_amount', ['reader', 'fundingOpen', 'amount'])
    .index('by_funding_due', ['fundingNextCheckAt'])
    .index('by_funding_review', ['fundingParked', 'funding.conflict'])
    .index('by_funding_tx', ['txHash'])
    .index('by_funding_commit', ['fundingCommitUntil'])
    .index('by_user_created', ['userId', 'createdAt'])
    .index('by_day_status', ['day', 'status'])
    .index('by_status_updated', ['status', 'updatedAt'])
    .index('by_reader', ['reader'])
    .index('by_article', ['articleId', 'createdAt']),

  /**
   * The last readiness check of a signing service (`sponsor`, `practice`):
   * which checks failed, when, and for which settings. Entries refuse unless
   * the latest check for the current settings passed recently. The causes
   * are for operations users only (`sponsorStore.getSignerReadiness`).
   */
  signerReadiness: defineTable({
    service: v.string(),
    /**
     * Written only by mutations: set by a passing check, and cleared by a
     * scheduled expiry at `readyUntil` unless a later check extended it. So a
     * subscribed client sees it turn false when checks stop.
     */
    ready: v.boolean(),
    readyUntil: v.number(),
    failed: v.array(v.string()),
    warnings: v.array(v.string()),
    /** A hash of the settings and the key (its public address), never of the secret. */
    fingerprint: v.string(),
    checkedAt: v.number(),
    /** A check in progress holds this lease, so concurrent callers run one check. */
    checkingUntil: v.optional(v.number()),
    /**
     * `practice` only: the Tab's own grant limits at this check, in base
     * units, as its admin set them on chain. Absent when they were not read.
     */
    grantLimits: v.optional(
      v.object({
        dailyCap: v.string(),
        readerCap: v.string(),
        keyCap: v.string(),
      })
    ),
    /**
     * Only with saved first tips on (`lib/feeWait.ts`). Present while the
     * fee this service pays for a first gift is too high: how many checks in
     * a row found it well under its cap (0 or 1). Absent otherwise.
     */
    feeCalm: v.optional(v.number()),
    /** When that last ended. */
    feeHighUntil: v.optional(v.number()),
    /**
     * With saved first tips on only: what this service's account (the
     * practice treasury or the sponsor) could pay above its floor at this
     * check, in base units.
     */
    spendable: v.optional(v.string()),
  }).index('by_service', ['service']),

  /**
   * The planned end of a service's `ready` (`sponsorStore.expireReadiness`),
   * so that the next passing check can take it back and plan a later one.
   */
  readinessExpiries: defineTable({
    service: v.string(),
    job: v.id('_scheduled_functions'),
  }).index('by_service', ['service']),

  /** Fees the sponsor paid per UTC day, for the global budget. */
  sponsorDays: defineTable({
    day: v.string(),
    spentStroops: v.string(),
  }).index('by_day', ['day']),

  // Originating session for each reader-requested sponsored call (dedicated
  // table so `sponsoredCalls` keeps its existing shape for clean rollbacks).
  sponsoredCallOrigins: defineTable({
    callId: v.id('sponsoredCalls'),
    sessionId: v.id('authSessions'),
  }).index('by_call', ['callId']),
}
