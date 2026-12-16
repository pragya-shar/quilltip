/**
 * The automatic collectible (docs/architecture/v2/06-app-integration.md,
 * section 6.3): one job row per article and chain epoch, and one row per chain
 * epoch with what a run leaves for the next one.
 *
 * Writers: `convex/nftAutoMintStore.ts`, and the indexed mint event through
 * `convex/lib/chain/mintJobs.ts`. Amounts are decimal strings of base units
 * (stroops of the threshold token).
 */
import { defineTable } from 'convex/server'
import { v, type Infer } from 'convex/values'

/**
 * `counting`: below the threshold by the last check. `queued`: at or above
 * it; the worker simulates `mint_eligible`. `prepared`: a signed envelope is
 * stored. `confirmed`: the transaction succeeded, or the contract says the
 * article is minted; the indexed row is awaited. `created`: an indexed
 * `articleNFTs` row exists, whoever minted. `held`: see `heldReason`.
 */
export const nftAutoMintState = v.union(
  v.literal('counting'),
  v.literal('queued'),
  v.literal('prepared'),
  v.literal('confirmed'),
  v.literal('created'),
  v.literal('held')
)
export type NftAutoMintState = Infer<typeof nftAutoMintState>

/**
 * Why a job waits. `paused`, `restore_required`, `minter_low` and
 * `fee_ceiling` are tried again after `retryAt`; the others wait for an
 * operator or for the indexed mint.
 */
export const nftAutoMintHeldReason = v.union(
  v.literal('paused'),
  v.literal('restore_required'),
  v.literal('minter_low'),
  v.literal('fee_ceiling'),
  v.literal('wrong_token'),
  v.literal('invalid_tab_total'),
  v.literal('attester_missing'),
  v.literal('attempts_exhausted'),
  v.literal('unconfirmed'),
  v.literal('sum_bound')
)
export type NftAutoMintHeldReason = Infer<typeof nftAutoMintHeldReason>

/** A step the worker asks of `nftAutoMintStore.advance`. */
export const nftAutoMintChange = v.union(
  v.object({
    kind: v.literal('validate'),
    /** Absent before the simulation: there is no envelope yet. */
    envelope: v.optional(
      v.object({ maxTime: v.number(), ledgerCloseTime: v.number() })
    ),
  }),
  v.object({
    kind: v.literal('hold'),
    reason: nftAutoMintHeldReason,
    /** `minter_low` only, for the alert line. Null: it could not be read. */
    balance: v.optional(v.union(v.string(), v.null())),
  }),
  v.object({ kind: v.literal('retry'), reason: v.string() }),
  v.object({
    kind: v.literal('refused'),
    code: v.union(v.literal(70), v.literal(71)),
  }),
  v.object({
    kind: v.literal('prepare'),
    envelopeXdr: v.string(),
    txHash: v.string(),
    firstPossibleLedger: v.number(),
    maxTime: v.number(),
    ledgerCloseTime: v.number(),
    tabTotalSent: v.string(),
  }),
  v.object({
    kind: v.literal('authorize'),
    txHash: v.string(),
    ledgerCloseTime: v.number(),
  }),
  v.object({
    kind: v.literal('complete'),
    txHash: v.string(),
    outcome: v.union(v.literal('success'), v.literal('failed')),
  }),
  v.object({
    kind: v.literal('expire'),
    txHash: v.string(),
    /** RPC still holds every ledger the envelope could have been in. */
    absenceProven: v.boolean(),
  })
)
export type NftAutoMintChange = Infer<typeof nftAutoMintChange>

/**
 * A settings problem that stops every article. `minter_key_shared`: the minter
 * key has another signing role too. `token_mismatch`: the balance contract and
 * the threshold count different tokens.
 */
export const nftAutoMintProblem = v.union(
  v.literal('minter_key_shared'),
  v.literal('token_mismatch')
)
export type NftAutoMintProblem = Infer<typeof nftAutoMintProblem>

/** A feed position: the indexed value and the row's `_creationTime`. */
const feedMark = v.object({ at: v.number(), tie: v.number() })

export const nftAutoMintTables = {
  nftAutoMints: defineTable({
    network: v.literal('TESTNET'),
    chainEpoch: v.string(),
    /** Core `article_id`, 32 bytes, lowercase hex. */
    articleKey: v.string(),
    articleId: v.id('articles'),
    nftContractId: v.string(),
    /** The Core contract whose total the job counts. */
    coreContractId: v.string(),
    /** The balance contract whose receipts `tabTotal` counts. */
    tabContractId: v.string(),
    /** The threshold token of the last check. */
    token: v.string(),
    /** From the last check: Core total, attested balance tips, threshold. */
    coreTotal: v.string(),
    tabTotal: v.string(),
    threshold: v.string(),
    state: nftAutoMintState,
    heldReason: v.optional(nftAutoMintHeldReason),
    /**
     * No new step before this time (ms); 0 when there is no wait. `confirmed`:
     * when a mint event that has not arrived is reported.
     */
    retryAt: v.number(),
    /**
     * Set when a ledger shows the envelope as failed: no new one before this
     * time (ms), whatever state the job takes in between.
     */
    failedUntil: v.optional(v.number()),
    /** The last refusal or retry reason, for operators. */
    lastError: v.optional(v.string()),
    /** The minter address that holds this job's envelope. */
    source: v.optional(v.string()),
    /** An envelope of this job may still use the minter's sequence. */
    sequenceOpen: v.boolean(),
    /** The stored envelope was authorized for broadcast. */
    dispatched: v.boolean(),
    envelopeXdr: v.optional(v.string()),
    txHash: v.optional(v.string()),
    /** Unix seconds: the envelope's upper time bound. */
    maxTime: v.optional(v.number()),
    firstPossibleLedger: v.optional(v.number()),
    /** The `tab_total` of the stored envelope. */
    tabTotalSent: v.optional(v.string()),
    /** Envelopes authorized for sending so far; at most `MAX_MINT_ENVELOPES`. */
    attempts: v.number(),
    nftId: v.optional(v.id('articleNFTs')),
    tokenId: v.optional(v.number()),
    /** When the totals were last summed (ms); 0 before the first check. */
    checkedAt: v.number(),
    /** A feed or the slow path asked for a check that has not run yet. */
    checkDue: v.boolean(),
    updatedAt: v.number(),
  })
    .index('by_article', ['network', 'chainEpoch', 'articleKey'])
    .index('by_article_id', ['articleId'])
    .index('by_state_retry', ['network', 'chainEpoch', 'state', 'retryAt'])
    /** Confirmed jobs of every epoch whose event has not arrived. */
    .index('by_network_state_retry', ['network', 'state', 'retryAt'])
    .index('by_state_checked', ['network', 'chainEpoch', 'state', 'checkedAt'])
    .index('by_check_due', ['network', 'chainEpoch', 'checkDue', 'checkedAt'])
    /** The open envelope, of any epoch and minter. */
    .index('by_open', ['network', 'sequenceOpen']),

  nftAutoMintRuns: defineTable({
    network: v.literal('TESTNET'),
    chainEpoch: v.string(),
    /**
     * Settled receipts, by `updatedAt`, read twice. `head`: the newest row read.
     * `sweep`: the second read, `FEED_SWEEP_DELAY_MS` behind the clock, which
     * finds a row that was committed behind `head`. Neither one moves back.
     */
    tab: v.object({ head: feedMark, sweep: feedMark }),
    /** Stored `tipped` events, by ledger: the newest row read. */
    core: feedMark,
    /**
     * Registered articles, read in a cycle: the `_creationTime` of the last row
     * read, or 0 where the cycle begins.
     */
    articles: v.number(),
    /**
     * Count only balance tips settled at or after this time (ms). Unset counts
     * every settled tip. Nothing in the code sets it.
     */
    countFrom: v.optional(v.number()),
    /** The problem last logged: one line when it changes, not on each run. */
    problem: v.optional(nftAutoMintProblem),
    updatedAt: v.number(),
  }).index('by_chain', ['network', 'chainEpoch']),
}
