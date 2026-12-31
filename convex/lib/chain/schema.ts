/**
 * Payments v2 schema pieces (docs/architecture/v2/06-app-integration.md,
 * section 6.2). `convex/schema.ts` spreads these into the existing tables and
 * the new chain tables.
 *
 * Conventions: every new row carries `network` and `chainEpoch`; amounts are
 * decimal strings of base units (stroops for the native token).
 * `tabTables` holds the tab ledger (`tabAccounts`, `tabSessionKeys`,
 * `tabReceipts`, `tabVouchers`, `tabSettlements`).
 */
import { defineTable } from 'convex/server'
import { v, type Infer } from 'convex/values'
import { expectedNftValidator } from './nftSchema'

export const chainNetworkValidator = v.union(
  v.literal('TESTNET'),
  v.literal('MAINNET')
)

/** States of a direct or batch tip, and of a chain submission. */
export const CHAIN_RECORD_STATUSES = [
  'PREPARED',
  'SUBMITTED',
  'CONFIRMED',
  'MISMATCH',
  'FAILED',
  'EXPIRED',
] as const
export type ChainRecordStatus = (typeof CHAIN_RECORD_STATUSES)[number]

export const chainRecordStatusValidator = v.union(
  v.literal('PREPARED'),
  v.literal('SUBMITTED'),
  v.literal('CONFIRMED'),
  v.literal('MISMATCH'),
  v.literal('FAILED'),
  v.literal('EXPIRED')
)

export const chainSubmissionKindValidator = v.union(
  v.literal('tip'),
  v.literal('tip_batch'),
  v.literal('register'),
  v.literal('content_update'),
  v.literal('author_propose'),
  v.literal('author_accept'),
  v.literal('tab'),
  v.literal('claim'),
  v.literal('nft')
)

/**
 * Expected on-chain values of an article submission (register, content
 * update, author change), fixed at prepare. Verification compares the
 * transaction's Core event with them. Bytes are lowercase hex.
 */
export const expectedArticleValidator = v.object({
  articleKey: v.string(),
  /** The address that signs: the transaction source and the authorising address. */
  signer: v.string(),
  author: v.optional(v.string()),
  articleRef: v.optional(v.string()),
  contentHash: v.optional(v.string()),
  arweaveId: v.optional(v.union(v.string(), v.null())),
  splits: v.optional(
    v.array(v.object({ recipient: v.string(), bps: v.number() }))
  ),
  contentVersion: v.optional(v.number()),
  newAuthor: v.optional(v.string()),
  liveUntilLedger: v.optional(v.number()),
})

/** A row a chain submission links to. */
export const chainRelatedValidator = v.union(
  v.object({ table: v.literal('tips'), id: v.id('tips') }),
  v.object({ table: v.literal('highlightTips'), id: v.id('highlightTips') }),
  v.object({ table: v.literal('chainArticles'), id: v.id('chainArticles') })
)

/**
 * Optional fields added to `tips` and `highlightTips`. v1 rows leave them
 * unset (the backfill sets `contractVersion: 'v1'`).
 */
export const tipChainFields = {
  contractVersion: v.optional(v.union(v.literal('v1'), v.literal('v2'))),
  channel: v.optional(
    v.union(v.literal('direct'), v.literal('batch'), v.literal('tab'))
  ),
  /** 16-byte idempotency key, lowercase hex. */
  clientRef: v.optional(v.string()),
  tokenContractId: v.optional(v.string()),
  grossBaseUnits: v.optional(v.string()),
  feeBaseUnits: v.optional(v.string()),
  netBaseUnits: v.optional(v.string()),
  onChainAuthorAddress: v.optional(v.string()),
  chainEventId: v.optional(v.string()),
  tabReceiptId: v.optional(v.string()),
  requestId: v.optional(v.string()),
  // Only a retired, unsigned tab prepare can name a successor. Its own
  // receipt state remains closed, including for device reconciliation.
  replacedByRequestId: v.optional(v.string()),
  submissionId: v.optional(v.id('chainSubmissions')),
  // Expected payment fields, set at prepare and never changed.
  /** `article_id`, 32 bytes, lowercase hex. */
  chainArticleKey: v.optional(v.string()),
  /** `highlight_id`, 32 bytes, lowercase hex (highlight tips only). */
  chainHighlightKey: v.optional(v.string()),
  expectedTipperAddress: v.optional(v.string()),
  expectedAuthorAddress: v.optional(v.string()),
  chainEpoch: v.optional(v.string()),
  /** Unix seconds; the transaction's upper time bound. */
  maxTime: v.optional(v.number()),
  /** Latest ledger known at prepare; the transaction must not be older. */
  createdLedger: v.optional(v.number()),
  // Verification results.
  mismatchReason: v.optional(v.string()),
  needsReview: v.optional(v.boolean()),
  chainContentHash: v.optional(v.string()),
  chainContentVersion: v.optional(v.number()),
  // Values decoded from the on-chain `Tipped` event, kept next to the
  // expected values above. `onChainAuthorAddress`, `feeBaseUnits` and
  // `netBaseUnits` are also decoded values.
  onChainTipperAddress: v.optional(v.string()),
  onChainTokenContractId: v.optional(v.string()),
  onChainGrossBaseUnits: v.optional(v.string()),
  onChainArticleKey: v.optional(v.string()),
  /** Null when the event carried no highlight. */
  onChainHighlightKey: v.optional(v.union(v.string(), v.null())),
  onChainClientRef: v.optional(v.string()),
  /** The number of recipients that the event names. Nothing writes or reads
   * it yet: the next release does, and a step back from that one to this one
   * must accept its rows. */
  onChainSplitCount: v.optional(v.number()),
  // Operator decision on a row flagged for review.
  reviewResolution: v.optional(
    v.union(v.literal('credit_decoded'), v.literal('no_credit'))
  ),
  reviewResolvedAt: v.optional(v.number()),
  reviewNote: v.optional(v.string()),
  /**
   * Tab tips only: what `tabs.prepareTip` returned. `tabs.submitTip`
   * re-checks it against the current pair state.
   */
  tabPrepare: v.optional(
    v.object({
      tabAccountId: v.id('tabAccounts'),
      keyId: v.number(),
      seq: v.number(),
      cumulativeBefore: v.string(),
      contentHash: v.string(),
      contentVersion: v.optional(v.number()),
    })
  ),
  /**
   * The personal share link the tip was opened from, recorded by
   * `tabs.submitTip` in the mutation that accepts the tip, after the server
   * checked the code (`convex/lib/counts/shareSource.ts`). Counted for the
   * sharer's lines only; never read for money.
   */
  sourceShareId: v.optional(v.id('shares')),
}

/** States of a tab receipt (06-app-integration.md, section 6.1). */
export const TAB_RECEIPT_STATUSES = [
  'ACCEPTED',
  'SETTLED',
  'SHORTFALL',
  'UNPAID',
  'REJECTED',
  'VOID_RESET',
] as const
export type TabReceiptStatus = (typeof TAB_RECEIPT_STATUSES)[number]

export const tabReceiptStatusValidator = v.union(
  v.literal('ACCEPTED'),
  v.literal('SETTLED'),
  v.literal('SHORTFALL'),
  v.literal('UNPAID'),
  v.literal('REJECTED'),
  v.literal('VOID_RESET')
)

/** `VoucherSkipped.reason` names (03-tab-contract.md, section 3.9). */
export const voucherSkipReasonValidator = v.union(
  v.literal('KEY_UNKNOWN'),
  v.literal('KEY_EXPIRED'),
  v.literal('STALE'),
  v.literal('SHORTFALL'),
  v.literal('NOT_ACCEPTED'),
  v.literal('UNKNOWN')
)

/**
 * Tab ledger tables (06-app-integration.md, section 6.2). Amounts are decimal
 * strings of base units. On-chain facts (`confirmedBalance`, `paidOnChain`,
 * key registration and revocation, account status) come only from indexed
 * Tab events; client input never sets them.
 */
/** Kinds of `tabOutsideEvents` rows (#647). */
export const tabOutsideKindValidator = v.union(
  v.literal('settled_no_voucher'),
  v.literal('settled_above_accepted'),
  v.literal('settled_no_account'),
  v.literal('key_undeclared'),
  v.literal('settled_not_sent')
)
export type TabOutsideKind = Infer<typeof tabOutsideKindValidator>

export const tabTables = {
  // Session IDs never enter tip rows returned to a writer or reader.
  tabPrepareOwners: defineTable({
    prepareId: v.union(v.id('tips'), v.id('highlightTips')),
    sessionId: v.id('authSessions'),
  }).index('by_prepare', ['prepareId']),
  /**
   * When an account's balance last stopped closing: one row for each account
   * with a withdrawal that ended. A tip pressed before that moment is never
   * accepted after it (`noteClosingEnd` in `tabLedger.ts`). It stands
   * apart from the tip rows, so closing or replacing a prepare cannot lose
   * it, and apart from `tabAccounts`, so an older server still accepts the
   * accounts it finds.
   */
  tabClosings: defineTable({
    tabAccountId: v.id('tabAccounts'),
    /** When the newest ledger that cancelled or paid out a withdrawal closed,
     * in Unix seconds, as `chainEvents` has it: the chain's own clock,
     * however late the event was read. */
    ledgerCloseTime: v.number(),
  }).index('by_account', ['tabAccountId']),
  /**
   * A reader's number (`tipRevision.ts`): a new random text with each
   * prepared tip, each accepted one, each end of a withdrawal and each word
   * that a saved first tip was sent. One row for each reader, not for each
   * balance: a reader can have one in each asset.
   */
  tipRevisions: defineTable({
    userId: v.id('users'),
    text: v.string(),
    changedAt: v.number(),
    /** The press whose prepare changed it last, if one did. */
    changedBy: v.optional(v.string()),
    /** The last change that `changedBy` did not make. */
    otherChangedAt: v.optional(v.number()),
  }).index('by_user', ['userId']),
  /**
   * One row for everybody, none before the first renewal or the end of old
   * pages: the text that every number and every request id begins with
   * (`renewRevisions`).
   */
  tipRenewals: defineTable({
    /** Sixteen lowercase letters and digits. */
    text: v.string(),
    /** Missing: never renewed. */
    renewedAt: v.optional(v.number()),
    /** When the database was last put back to a copy. */
    restoredAt: v.optional(v.number()),
    /** The texts written since then, the present one included. */
    texts: v.array(v.string()),
    /** Since when pages of an earlier release make no new tip
     * (`tabs.endOldPages`). Missing: they do. */
    oldPagesEndedAt: v.optional(v.number()),
  }),
  /**
   * What a prepared tip keeps of the press that has it. Apart from the tip
   * rows, so an older release still accepts the rows it finds. A release, a
   * replacement and an acceptance leave it in place.
   */
  tipPresses: defineTable({
    prepareId: v.union(v.id('tips'), v.id('highlightTips')),
    /** The tip's reader. */
    userId: v.id('users'),
    /** Missing: a page of an earlier release, or the server itself. */
    pressId: v.optional(v.string()),
    /** The press that this tip was first offered for. A later press that goes
     * on with the tip, under whatever id, names it. Without a press: the id
     * that the tip was first asked under (`pressOfId`). */
    firstPressId: v.string(),
    /** What the call that made the prepare sent as `seenRevision`: a number,
     * null, or nothing. `server`: the server sent a held or saved tip. */
    seen: v.union(
      v.literal('number'),
      v.literal('null'),
      v.literal('none'),
      v.literal('server')
    ),
    /** The change of the number that this press's prepare made. */
    step: v.object({ from: v.string(), to: v.string() }),
    steppedAt: v.number(),
    /** The last change by another press before that step. */
    beforeAt: v.union(v.number(), v.null()),
    /** The press's own first step: the end of a withdrawal is asked for it. */
    firstAt: v.number(),
    /** The change of the number that the acceptance made. */
    acceptance: v.optional(
      v.object({ from: v.string(), to: v.string(), at: v.number() })
    ),
    /** The end of the reader's withdrawal closed the tip, unsent. */
    endedBy: v.optional(v.literal('withdrawal')),
  })
    .index('by_prepare', ['prepareId'])
    .index('by_first_press', ['userId', 'firstPressId']),
  /**
   * Two first presses of one tip. A page of an earlier release did not name
   * the first press, or its server did not keep it, and a later call knew
   * both. Whoever names one of them asks for the tips of both.
   */
  joinedPresses: defineTable({
    userId: v.id('users'),
    firstPressId: v.string(),
    otherPressId: v.string(),
  })
    .index('by_first', ['userId', 'firstPressId'])
    .index('by_other', ['userId', 'otherPressId']),
  /**
   * The first press of a saved first tip (`savedTips.save`), for the press row
   * that its acceptance makes. None: a page of an earlier release saved it.
   */
  savedTipPresses: defineTable({
    userId: v.id('users'),
    savedTipId: v.id('savedTips'),
    firstPressId: v.string(),
  })
    .index('by_saved_tip', ['savedTipId'])
    .index('by_user', ['userId']),
  tabAccounts: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    userId: v.id('users'),
    readerAddress: v.string(),
    tabContractId: v.string(),
    status: v.union(
      v.literal('OPEN'),
      v.literal('CLOSING'),
      v.literal('CLOSED')
    ),
    /** The reader's on-chain balance, from indexed events. */
    confirmedBalance: v.string(),
    /** Accepted but not yet settled: Σ (cumulative − paidOnChain) over pairs. */
    outstanding: v.string(),
    /**
     * Settled by the settler's own record but not yet debited from
     * `confirmedBalance` by the indexed `TabSettled` event:
     * Σ max(0, paidOnChain − indexed paid) over pairs. Spendable is
     * `confirmedBalance − outstanding − settledUnindexed`. Unset is zero.
     */
    settledUnindexed: v.optional(v.string()),
    /**
     * When `settledUnindexed` last rose above 0 (ms). Unset while it is 0.
     * The operations check lists accounts where it stays set too long.
     */
    settledUnindexedSince: v.optional(v.number()),
    /** Accepted today (UTC), for `TAB_DAILY_LIMIT`. */
    acceptedToday: v.string(),
    /** `YYYY-MM-DD` (UTC) that `acceptedToday` counts. */
    acceptedDay: v.string(),
    /**
     * Unspent gift in `confirmedBalance` (base units), from `SessionGranted`
     * and `GiftGranted`, less what granted keys' settled tips spent of it.
     * Two pots: only a granted key spends the gift, any other key only
     * `confirmedBalance − gift`. Tippable, never withdrawn. Unset is zero.
     */
    gift: v.optional(v.string()),
    /**
     * RPC id of the newest gift event (or reconciliation) that set `gift`
     * absolutely; `gift` is that value less the granted debits after it
     * (`tabGiftDebits`).
     */
    giftEventId: v.optional(v.string()),
    /**
     * When a grant event (`SessionGranted`, `GiftGranted`, `GrantKeyRaised`)
     * was first handled for this account. Only the grant handlers set it;
     * a reconciliation never does. Unset on every account from before it:
     * grants were never on.
     */
    grantSeenAt: v.optional(v.number()),
    /**
     * Set by `Withdrawn`, whose balance is the mirror's gift: while
     * `balanceEventId` is still this event, a granted settlement older than it
     * that arrives late was not in that gift, and lowers the balance too.
     */
    balanceFromGiftEventId: v.optional(v.string()),
    /**
     * Accepted on `acceptedDay`, in the tips' own US cents: the daily limit
     * is in dollars, so a price move during the day does not change it.
     * Unset on accounts from before it existed (read as the base units at
     * the tip's price).
     */
    acceptedTodayCents: v.optional(v.number()),
    withdrawUnlockLedger: v.optional(v.number()),
    /** RPC id of the newest event that set the balance absolutely. */
    balanceEventId: v.optional(v.string()),
    /**
     * Ledger of that balance: an absolute balance event's ledger, or the
     * ledger a reconciliation read the chain at. Unset on rows written
     * before this field; such rows release no reserve by ledger order.
     */
    balanceLedger: v.optional(v.number()),
    /**
     * Rows written before `tabBalanceDebits`: `TabSettled` debits applied
     * after `balanceEventId`. Read, never extended; the next absolute
     * balance drops the entries it covers.
     */
    settledSinceBalance: v.array(
      v.object({ eventId: v.string(), gross: v.string() })
    ),
    /**
     * Set when an absolute balance arrived after more debits than one
     * transaction may read (`debitsAfter`): its balance was not applied, and
     * the account accepts no tab tip until a newer absolute balance or a
     * reconciliation against the contract sets the balance.
     */
    reconcileRequired: v.optional(
      v.object({ eventId: v.string(), ledger: v.number(), since: v.number() })
    ),
    /**
     * Set when events of this reader may have been handled out of chain
     * order: an operator backfill (`backfill`), an event older than
     * `lastEventId` (`out_of_order`), a handler that threw
     * (`handler_error`), a grant event without its key
     * (`grant_without_key`). The mirror is exact only in chain order, so the
     * account accepts no tab tip until a reconciliation against the
     * contract clears it.
     */
    orderFence: v.optional(
      v.object({
        since: v.number(),
        reason: v.string(),
        /**
         * Automatic reconciliations started for this fence
         * (`chain/tabReconcile:reconcileFenced`), and when the last began.
         */
        autoTries: v.optional(v.number()),
        autoAt: v.optional(v.number()),
        /**
         * When the next automatic try is due; 0 when no try is left. Unset
         * on a fence the cron has not seen yet, which is due at once.
         */
        autoDue: v.optional(v.number()),
        /** An automatic try runs until this time unless it ends first. */
        autoRunUntil: v.optional(v.number()),
        /** When the try that holds `autoRunUntil` started (it names the hold). */
        autoRunStart: v.optional(v.number()),
      })
    ),
    /**
     * The newest Tab event id handled for this account (its high-water
     * mark). An older event handled after it is out of chain order and
     * fences the account (`orderFence`, `out_of_order`).
     */
    lastEventId: v.optional(v.string()),
    /** RPC id of the newest event that set `status`. */
    statusEventId: v.optional(v.string()),
    /**
     * Running total, in US cents at tip time, of the reader's receipts that
     * still reserve the balance (`ACCEPTED`, `SHORTFALL`). Kept by
     * `syncReceiptMoney`; unset before it ran for this account.
     */
    reservedCents: v.optional(v.number()),
    /** Keys the client announced before registering them on chain. */
    pendingKeys: v.array(
      v.object({
        publicKey: v.string(),
        extractable: v.boolean(),
        declaredAt: v.number(),
      })
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_reader', ['readerAddress'])
    // A reader has one account per balance contract, so one per token, in
    // each chain epoch. The epoch is in the key: a lookup never reads past
    // the rows of earlier epochs.
    .index('by_reader_contract', [
      'readerAddress',
      'tabContractId',
      'chainEpoch',
    ])
    .index('by_status', ['status'])
    .index('by_unindexed_since', ['settledUnindexedSince'])
    .index('by_reconcile_required', ['reconcileRequired.since'])
    .index('by_order_fence', ['orderFence.since'])
    .index('by_epoch_auto_due', [
      'network',
      'chainEpoch',
      'orderFence.autoDue',
      'orderFence.since',
    ])
    // One balance contract's rows in one epoch: rows of another contract
    // never take a place in a bounded read of these.
    .index('by_contract_status', ['tabContractId', 'chainEpoch', 'status'])
    .index('by_contract_auto_due', [
      'network',
      'chainEpoch',
      'tabContractId',
      'orderFence.autoDue',
      'orderFence.since',
    ]),

  tabSessionKeys: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    tabAccountId: v.id('tabAccounts'),
    keyId: v.number(),
    /** ed25519, lowercase hex. Unset only while `KeyRevoked` arrived first. */
    publicKey: v.optional(v.string()),
    validUntilLedger: v.number(),
    spendLimit: v.string(),
    /** Σ paidOnChain over this key's pairs. */
    spentOnChain: v.string(),
    /** Σ accepted cumulative over this key's pairs. */
    acceptedTotal: v.string(),
    /** Revoked on chain (`KeyRevoked`) or by the reader in the app. */
    revoked: v.boolean(),
    revokedInApp: v.optional(v.boolean()),
    extractable: v.boolean(),
    /** Registered by `grant_session`: it spends gift only. */
    granted: v.optional(v.boolean()),
    registeredEventId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_account_key', ['tabAccountId', 'keyId'])
    // The keys not turned off, by their end: live keys without reading the
    // turned-off or ended ones.
    .index('by_account_live', ['tabAccountId', 'revoked', 'validUntilLedger']),

  tabReceipts: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    tabAccountId: v.id('tabAccounts'),
    keyId: v.number(),
    writerAddress: v.string(),
    authorId: v.id('users'),
    articleId: v.id('articles'),
    /** `article_id`, 32 bytes, lowercase hex. */
    articleKey: v.string(),
    /** `highlight_id`, 32 bytes, lowercase hex. */
    highlightId: v.optional(v.string()),
    seq: v.number(),
    amount: v.string(),
    cumulativeAfter: v.string(),
    clientRef: v.string(),
    contentHash: v.string(),
    leafHash: v.string(),
    tipRowId: v.union(v.id('tips'), v.id('highlightTips')),
    status: tabReceiptStatusValidator,
    settlementId: v.optional(v.id('tabSettlements')),
    /** The voucher that first anchored this receipt, as accepted. */
    receiptsRoot: v.string(),
    voucherSignature: v.string(),
    acceptorPublicKey: v.string(),
    acceptanceSignature: v.string(),
    acceptedAt: v.number(),
    settledEventId: v.optional(v.string()),
    /** Signed by a granted key: its cents are practice money. */
    granted: v.optional(v.boolean()),
    /** The practice cents this receipt last counted as spent. */
    giftCentsApplied: v.optional(v.number()),
    /**
     * The tip's US cents as the reader chose them, copied from the tip row at
     * acceptance so the money views read one table. Unset on receipts
     * accepted before it existed; readers fall back to the tip row.
     */
    amountCents: v.optional(v.number()),
    /** The client's `requestId` of the tip, copied from the tip row. */
    requestId: v.optional(v.string()),
    /**
     * The status whose money the running figures (`tabAccounts.reservedCents`,
     * the `authorEarnings.balance*` fields) include. `syncReceiptMoney` moves
     * the receipt's money from this status to `status` once; unset means none.
     */
    moneyAppliedStatus: v.optional(tabReceiptStatusValidator),
    /** The cents this receipt holds in its writer bucket (pending, on hold
     * or not paid); unset on receipts applied before it existed. */
    moneyAppliedCents: v.optional(v.number()),
    /** The reader's cents it reserves (its unpaid part); unset as above. */
    moneyReservedCents: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_pair_seq', ['tabAccountId', 'keyId', 'writerAddress', 'seq'])
    /** A reader's receipts by time, for the tab screens' recent tips. */
    .index('by_account_accepted', ['tabAccountId', 'acceptedAt'])
    /** A reader's receipts on one article, for their own tipped lines. */
    .index('by_account_article', ['tabAccountId', 'articleId', 'acceptedAt'])
    /** A writer's receipts by time, for the writer's earnings list. */
    .index('by_author_accepted', ['authorId', 'acceptedAt'])
    /** One article's receipts by time, for its writer's list of the words
     * readers tipped (`activity.tippedWords`). Read only. */
    .index('by_epoch_article_accepted', [
      'chainEpoch',
      'articleId',
      'acceptedAt',
    ])
    .index('by_status_created', ['status', 'createdAt'])
    .index('by_client_ref', ['clientRef'])
    .index('by_request', ['requestId'])
    .index('by_author_status_accepted', ['authorId', 'status', 'acceptedAt'])
    /**
     * Receipts by status and last change: the automatic collectible's feed
     * of settled receipts (`convex/nftAutoMintStore.ts`). Read only.
     */
    .index('by_status_updated', ['status', 'updatedAt'])
    /**
     * One article's receipts in one status and chain epoch, by last change:
     * the automatic collectible's sum (`convex/lib/chain/mintTotals.ts`). Read
     * only.
     */
    .index('by_epoch_article_status_updated', [
      'chainEpoch',
      'articleKey',
      'status',
      'updatedAt',
    ]),

  tabVouchers: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    tabAccountId: v.id('tabAccounts'),
    tabContractId: v.string(),
    tokenContractId: v.string(),
    readerAddress: v.string(),
    keyId: v.number(),
    writerAddress: v.string(),
    /** The writer's user, credited with the pair's earnings. */
    authorId: v.id('users'),
    /** The latest accepted voucher of the pair. */
    cumulative: v.string(),
    receiptsRoot: v.string(),
    /** Leaf hashes in `seq` order, at most 256. */
    leafHashes: v.array(v.string()),
    signature: v.string(),
    acceptance: v.object({ acceptor: v.string(), signature: v.string() }),
    seq: v.number(),
    paidOnChain: v.string(),
    /**
     * Paid ranges `[paid_after − gross, paid_after]` of the `TabSettled`
     * events the indexer applied, merged. Their total is the part of
     * `paidOnChain` already debited from `confirmedBalance`. Unset means
     * all of `paidOnChain` (rows written before this field).
     */
    indexedPaid: v.optional(
      v.array(v.object({ from: v.string(), to: v.string() }))
    ),
    /**
     * While `paidOnChain` is above the indexed ranges: a ledger at or after
     * every payment in that gap (the settler's transaction ledger, or the
     * ledger of the event that raised `paidOnChain`). An absolute balance
     * from a later ledger already includes those debits. Unset with a gap
     * means unknown: only a reconciliation releases it.
     */
    paidLedger: v.optional(v.number()),
    /** True while `paidOnChain < cumulative` and the pair can still settle. */
    unsettled: v.boolean(),
    /** Acceptance time of the oldest receipt not yet settled. */
    oldestUnsettledAt: v.optional(v.number()),
    state: v.union(
      v.literal('ACTIVE'),
      v.literal('UNPAID'),
      v.literal('VOID_RESET'),
      v.literal('REJECTED')
    ),
    /**
     * Last ledger at which the contract settles this pair:
     * the key's `valid_until + SETTLE_GRACE`.
     */
    settleBy: v.optional(v.number()),
    /**
     * Settler queue. `ready`: unsettled and selectable. `blocked`: skipped
     * as `SHORTFALL`, waiting for a deposit. `inflight`: in an unfinished
     * settlement. `done`: nothing left to settle, or a terminal state.
     */
    settleQueue: v.optional(
      v.union(
        v.literal('ready'),
        v.literal('blocked'),
        v.literal('inflight'),
        v.literal('done')
      )
    ),
    /** The unfinished settlement that holds this pair. */
    settlementId: v.optional(v.id('tabSettlements')),
    rejectedReason: v.optional(v.string()),
    /** The pair's figures last applied to `authorEarnings` (section 6.2). */
    earnedNet: v.string(),
    pendingNet: v.string(),
    lastSkipReason: v.optional(voucherSkipReasonValidator),
    lastSkipEventId: v.optional(v.string()),
    /**
     * Set while the pair is parked because a confirmed settlement skipped it
     * for a reason the settler does not handle, or did not answer for it
     * (`settlementStore.ts`, `parkUnsettled`). `since`: when it was first
     * parked (ms). `returns`: how often the fallback run has put it back in
     * the queue. `retryAt`: when it may be put back next, or null when it is
     * in the queue again or has used every return. Unset on a pair parked
     * for a short payment, which waits for the reader's deposit.
     */
    parked: v.optional(
      v.object({
        since: v.number(),
        returns: v.number(),
        retryAt: v.union(v.number(), v.null()),
        reason: voucherSkipReasonValidator,
      })
    ),
    /** RPC id of the newest `TabSettled` applied. */
    lastSettledEventId: v.optional(v.string()),
    acceptedAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_pair', ['tabAccountId', 'keyId', 'writerAddress'])
    .index('by_account_queue', ['tabAccountId', 'settleQueue'])
    .index('by_parked_retry', ['parked.retryAt'])
    .index('by_parked_since', ['parked.since'])
    .index('by_writer', ['writerAddress'])
    .index('by_writer_chain', [
      'writerAddress',
      'chainEpoch',
      'tabContractId',
      'authorId',
    ])
    .index('by_due', ['unsettled', 'oldestUnsettledAt'])
    .index('by_queue_settle_by', ['settleQueue', 'settleBy'])
    .index('by_queue_age', ['settleQueue', 'oldestUnsettledAt'])
    // One balance contract's queue in one epoch: rows of another contract
    // never take a place in a bounded read of these.
    .index('by_contract_settle_by', [
      'tabContractId',
      'chainEpoch',
      'settleQueue',
      'settleBy',
    ])
    .index('by_contract_age', [
      'tabContractId',
      'chainEpoch',
      'settleQueue',
      'oldestUnsettledAt',
    ])
    .index('by_contract_parked_retry', [
      'tabContractId',
      'chainEpoch',
      'parked.retryAt',
    ])
    .index('by_epoch_state', ['chainEpoch', 'state']),

  tabSettlements: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    tabContractId: v.optional(v.string()),
    submissionId: v.optional(v.id('chainSubmissions')),
    /** `localKey` or `relayer`. */
    submitter: v.optional(v.string()),
    /** The submitter's stable reference (the transaction hash for `localKey`). */
    reference: v.optional(v.string()),
    txHash: v.optional(v.string()),
    /** Signed envelope, kept so a crash after recording can re-send it. */
    envelopeXdr: v.optional(v.string()),
    /** Unix seconds; the transaction's upper time bound. */
    maxTime: v.optional(v.number()),
    /**
     * Unix seconds: the ledger close time with which a run of another
     * balance contract proved that this open settlement's time had passed, so
     * it keeps no other work from sending. Its result can still be unknown.
     */
    holdEndedAt: v.optional(v.number()),
    voucherIds: v.array(v.id('tabVouchers')),
    /** The cumulative amount submitted for each voucher, in order. */
    cumulatives: v.optional(v.array(v.string())),
    gross: v.string(),
    fee: v.string(),
    settled: v.optional(v.number()),
    skipped: v.optional(v.number()),
    ledger: v.optional(v.number()),
    status: chainRecordStatusValidator,
    attempts: v.optional(v.number()),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_status', ['status'])
    // Whether a settlement on chain is one this deployment sent.
    .index('by_epoch_tx', ['chainEpoch', 'txHash']),

  /**
   * Each `Claimed` event applied to a writer's collected earnings
   * (`authorEarnings.collectedBaseUnits`), kept for good. The RPC event id
   * is the ledger, transaction, operation and event index, so a restore, a
   * backfill or rebuilt `chainEvents` rows give the same id; ids restart
   * after a testnet reset, hence the epoch. An event with a record is not
   * applied again.
   */
  tabClaims: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    /** RPC id of the `Claimed` event. */
    eventId: v.string(),
    txHash: v.string(),
    ledger: v.number(),
    recipient: v.string(),
    userId: v.id('users'),
    token: v.string(),
    amount: v.string(),
    /** `seeded`: recorded for an event applied before this table existed. */
    source: v.union(v.literal('applied'), v.literal('seeded')),
    createdAt: v.number(),
  })
    .index('by_epoch_event', ['chainEpoch', 'eventId'])
    .index('by_user_token', ['userId', 'token'])
    .index('by_epoch_tx', ['chainEpoch', 'txHash'])
    .index('by_epoch_recipient_ledger', ['chainEpoch', 'recipient', 'ledger']),

  /** Corrections of `collectedBaseUnits` from the `tabClaims` records. */
  tabClaimCorrections: defineTable({
    userId: v.id('users'),
    token: v.string(),
    before: v.string(),
    after: v.string(),
    claims: v.number(),
    note: v.optional(v.string()),
    createdAt: v.number(),
  }).index('by_user', ['userId', 'createdAt']),

  /**
   * `TabSettled` debits applied to a reader's `confirmedBalance` and not yet
   * covered by an absolute balance: one row per event, so a re-dispatch or
   * replay of the event finds its row and debits nothing, however many
   * settlements came after it. An absolute balance that applies subtracts
   * the rows after its event and deletes the rows before it.
   */
  tabBalanceDebits: defineTable({
    tabAccountId: v.id('tabAccounts'),
    /** RPC id of the `TabSettled` event. */
    eventId: v.string(),
    gross: v.string(),
    createdAt: v.number(),
  }).index('by_account_event', ['tabAccountId', 'eventId']),

  /**
   * Every `TabSettled`, one row per event with its key: the gift's debits,
   * kept as the balance keeps its own (`tabBalanceDebits`). A gift event sets
   * the gift to its `gift_after` less the applied debits after it, so a
   * settlement indexed late, twice, around a gift event or before its key's
   * mark is counted once and in order. Rows at or before the account's
   * `giftEventId` are deleted when a gift event or a reconciliation sets it
   * (`pruneGiftDebits`).
   */
  tabGiftDebits: defineTable({
    tabAccountId: v.id('tabAccounts'),
    /** RPC id of the `TabSettled` event. */
    eventId: v.string(),
    gross: v.string(),
    /** The settling key; unset on rows written before it. */
    keyId: v.optional(v.number()),
    /**
     * True when it counts against the gift: its key was granted when it
     * was recorded, or was marked later. False waits for a mark. Unset
     * reads as true (rows written before it).
     */
    applied: v.optional(v.boolean()),
    createdAt: v.number(),
  })
    .index('by_account_event', ['tabAccountId', 'eventId'])
    .index('by_account_key', ['tabAccountId', 'keyId', 'applied']),

  /**
   * Settlement reserves released without their `TabSettled` event: by a
   * later absolute balance (`balance_event`) or by an operator
   * reconciliation against the contract (`reconcile`). One row per release.
   */
  tabReserveReleases: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    tabAccountId: v.id('tabAccounts'),
    source: v.union(v.literal('balance_event'), v.literal('reconcile')),
    /** The absolute balance's ledger, or the ledger the chain was read at. */
    ledger: v.number(),
    eventId: v.optional(v.string()),
    pairs: v.array(
      v.object({
        voucherId: v.id('tabVouchers'),
        keyId: v.number(),
        writerAddress: v.string(),
        paidBefore: v.string(),
        paidAfter: v.string(),
        released: v.string(),
      })
    ),
    balanceBefore: v.string(),
    balanceAfter: v.string(),
    settledUnindexedBefore: v.string(),
    settledUnindexedAfter: v.string(),
    spendableBefore: v.string(),
    spendableAfter: v.string(),
    note: v.optional(v.string()),
    createdAt: v.number(),
  }).index('by_account', ['tabAccountId', 'createdAt']),

  /**
   * Tab events this deployment did not originate (#647): a `TabSettled` with
   * no voucher of this deployment or above the cumulative it accepted, and a
   * `KeyRegistered` with no in-app declaration. One row per event, kept for
   * good and keyed like `tabClaims`, so a replay, a re-dispatch or rebuilt
   * `chainEvents` rows add nothing. The row changes no figure.
   * docs/operations/chain-runbook.md, "Tab activity not accepted here".
   */
  tabOutsideEvents: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    /** RPC id of the event. */
    eventId: v.string(),
    kind: tabOutsideKindValidator,
    /** Unset when the reader has no account in this epoch. */
    tabAccountId: v.optional(v.id('tabAccounts')),
    keyId: v.number(),
    /** `TabSettled` only. */
    gross: v.optional(v.string()),
    cumulative: v.optional(v.string()),
    /** `settled_above_accepted` only: the voucher's stored cumulative. */
    acceptedCumulative: v.optional(v.string()),
    /** `TabSettled.by_writer`: true for `settle_own`, false for `settle`. */
    byWriter: v.optional(v.boolean()),
    ledger: v.number(),
    txHash: v.string(),
    createdAt: v.number(),
    acknowledgedAt: v.optional(v.number()),
    acknowledgedNote: v.optional(v.string()),
  })
    .index('by_epoch_event', ['chainEpoch', 'eventId'])
    .index('by_open', ['acknowledgedAt', 'createdAt']),
}

export const chainTables = {
  chainConfig: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    coreContractId: v.optional(v.string()),
    tabContractId: v.optional(v.string()),
    nftContractId: v.optional(v.string()),
    tokenContractId: v.optional(v.string()),
    minTip: v.optional(v.string()),
    feeBps: v.optional(v.number()),
    nftThreshold: v.optional(v.string()),
    /** Token whose Core total the NFT threshold compares. */
    nftThresholdToken: v.optional(v.string()),
    /** Tab `config().acceptor_keys`, lowercase hex (current first). */
    tabAcceptorKeys: v.optional(v.array(v.string())),
    /** Holders of the Tab's `settler` role (`get_role_member`), G addresses. */
    tabSettlers: v.optional(v.array(v.string())),
    /**
     * The token contract the Tab holds, as its own `config().token` reads:
     * what the contract holds, not what the settings say
     * (`tokenContractId`). The token check compares this
     * (`stateFromChainConfig`); unset, the token counts as not checked.
     */
    tabTokenContractId: v.optional(v.string()),
    /**
     * When one refresh last read all of the Tab's state that tab readiness
     * uses: acceptor keys, settler role holders and pause. A failed read
     * keeps the previous values; readiness counts them only while this is
     * recent against `refreshedAt` (`TAB_STATE_MAX_AGE_MS`).
     */
    tabStateReadAt: v.optional(v.number()),
    paused: v.object({
      core: v.optional(v.boolean()),
      tab: v.optional(v.boolean()),
      nft: v.optional(v.boolean()),
    }),
    refreshedAt: v.number(),
    lastError: v.optional(v.string()),
  }).index('by_network', ['network']),

  chainArticles: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    articleId: v.id('articles'),
    articleKey: v.string(),
    authorAddress: v.string(),
    pendingAuthor: v.optional(v.string()),
    contentHash: v.string(),
    arweaveId: v.optional(v.string()),
    contentVersion: v.number(),
    splits: v.array(v.object({ recipient: v.string(), bps: v.number() })),
    /** Gross cumulative total per token contract ID, from `Tipped.total_after`. */
    totals: v.record(v.string(), v.string()),
    status: v.union(
      v.literal('PREPARED'),
      v.literal('SUBMITTED'),
      v.literal('REGISTERED'),
      v.literal('FAILED')
    ),
    registeredLedger: v.optional(v.number()),
    txHash: v.optional(v.string()),
    /** `article_ref`, 32 bytes, lowercase hex. */
    articleRef: v.optional(v.string()),
    /** Ledger until which `pendingAuthor` may accept. */
    pendingAuthorLiveUntil: v.optional(v.number()),
    /** The latest article submission (register, update or author change). */
    lastSubmissionId: v.optional(v.id('chainSubmissions')),
    /** RPC id of the last event applied; older events are ignored. */
    lastEventId: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index('by_article', ['articleId'])
    .index('by_article_key', ['articleKey'])
    .index('by_author_address', ['authorAddress']),

  chainSubmissions: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    kind: chainSubmissionKindValidator,
    userId: v.optional(v.id('users')),
    contractId: v.string(),
    /** Client idempotency key for the prepare call. */
    requestId: v.string(),
    /** NFT submissions only: the values verification expects. */
    expectedNft: v.optional(expectedNftValidator),
    /**
     * NFT submissions only: `<nft contract>:mint:<article key>` or
     * `<nft contract>:token:<token id>`, so an indexed event finds them.
     */
    nftKey: v.optional(v.string()),
    clientRefs: v.array(v.string()),
    txHash: v.optional(v.string()),
    /** Unix seconds; the transaction's upper time bound. */
    maxTime: v.number(),
    createdLedger: v.optional(v.number()),
    status: chainRecordStatusValidator,
    attempts: v.number(),
    lastError: v.optional(v.string()),
    mismatchReason: v.optional(v.string()),
    needsReview: v.optional(v.boolean()),
    related: v.array(chainRelatedValidator),
    /** Article submissions only: the values verification expects. */
    expectedArticle: v.optional(expectedArticleValidator),
    ledger: v.optional(v.number()),
    /**
     * Who pays a tip submission when it is not a signed-in user's linked
     * wallet (`convex/walletTips.ts`). `wallet`: the address that signs,
     * known only by its signature; it carries no account, profile or
     * verified identity. Unset for every other submission. A later payer
     * type is a new literal here, never a reuse of `wallet`.
     */
    payerKind: v.optional(v.literal('wallet')),
    /** The paying address for `payerKind`; the transaction source. */
    payerAddress: v.optional(v.string()),
    /**
     * SHA-256 (lowercase hex) of the observer key the browser that started
     * a wallet tip holds. Its status is readable only with that key.
     */
    observerKeyHash: v.optional(v.string()),
    /** The article's on-chain content version bound at prepare. */
    boundContentVersion: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_request', ['requestId'])
    // A writer's own article requests by kind: which wallets their
    // registered articles pay (`convex/earnings.ts`, `walletsOf`).
    .index('by_user_kind_epoch', ['userId', 'kind', 'chainEpoch'])
    .index('by_tx', ['txHash'])
    .index('by_status_updated', ['status', 'updatedAt'])
    .index('by_nft_key', ['nftKey'])
    // Every other submission (payerKind unset) for recheckPending, and the
    // wallet tips for their sweep (convex/walletTipSweep.ts), apart.
    .index('by_payer_status_updated', ['payerKind', 'status', 'updatedAt'])
    .index('by_payer_status_max_time', ['payerKind', 'status', 'maxTime']),

  chainEvents: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    eventId: v.string(),
    contractId: v.string(),
    ledger: v.number(),
    ledgerCloseTime: v.number(),
    txHash: v.string(),
    type: v.string(),
    topics: v.array(v.any()),
    data: v.any(),
    /** `Tipped.client_ref` in hex, so rule (b) can find a record's event. */
    clientRef: v.optional(v.string()),
    handled: v.union(
      v.literal('pending'),
      v.literal('done'),
      v.literal('orphan'),
      v.literal('error')
    ),
    /**
     * When a handler first ran for this row (ms). A row dispatched again
     * after that (forced back to `pending`, an `error` retried) is handled
     * again idempotently and is not counted as out of chain order.
     */
    firstHandledAt: v.optional(v.number()),
  })
    .index('by_event_id', ['eventId'])
    .index('by_type_ledger', ['type', 'ledger'])
    .index('by_tx', ['txHash'])
    // Chain order within a state: a re-dispatch takes pending events oldest
    // first.
    .index('by_handled', ['handled', 'eventId'])
    // A reconciliation's unhandled events: one epoch and contract.
    .index('by_handled_contract', [
      'handled',
      'chainEpoch',
      'contractId',
      'eventId',
    ])
    .index('by_client_ref', ['clientRef']),

  chainCursor: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    cursor: v.optional(v.string()),
    lastLedger: v.number(),
    /** Unix seconds. */
    lastLedgerCloseTime: v.number(),
    latestLedger: v.number(),
    oldestLedger: v.number(),
    lagLedgers: v.number(),
    status: v.union(
      v.literal('OK'),
      v.literal('LAGGING'),
      v.literal('BEHIND_RETENTION'),
      // The ledger sequence dropped or a contract instance is missing. The
      // indexer stops until an operator starts a new epoch or replays.
      v.literal('RESET_DETECTED')
    ),
    /** First ledger to read when `cursor` is unset (start or replay). */
    startLedger: v.optional(v.number()),
    /** Why the indexer stopped, for `BEHIND_RETENTION` and `RESET_DETECTED`. */
    statusReason: v.optional(v.string()),
    lastRunAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('by_network', ['network']),

  chainLeases: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    name: v.string(),
    holder: v.string(),
    expiresAt: v.number(),
    /**
     * `settler` only: end of the last run that did not fail (#647). Read by
     * `/ops/chain` for settler freshness; no other lease sets it.
     */
    lastOkAt: v.optional(v.number()),
  }).index('by_name', ['name']),

  // One successful run, separate from the lease schema used by older
  // releases. Never infer the scope from the current lease holder.
  settlerRunStatus: defineTable({
    leaseId: v.id('chainLeases'),
    at: v.number(),
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    tabContractId: v.string(),
  }),

  /**
   * Where the wallet tip sweep (convex/walletTipSweep.ts) has read Core's
   * events to, per network and epoch: one row.
   */
  walletTipSweep: defineTable({
    network: chainNetworkValidator,
    chainEpoch: v.string(),
    /** The RPC cursor the next read continues from. */
    cursor: v.optional(v.string()),
    /** The first ledger to read when there is no cursor. */
    startLedger: v.optional(v.number()),
    /**
     * Server time (ms): every wallet tip prepared at or after it is covered
     * from its start by the reads since, so the sweep may expire it.
     */
    coveredSince: v.number(),
    /** Close time (Unix seconds) of the last ledger read to the end. */
    coveredThrough: v.optional(v.number()),
    /** Runs that failed in a row, and when the next run may start (ms). */
    failures: v.number(),
    retryAt: v.number(),
    lastError: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('by_network_epoch', ['network', 'chainEpoch']),

  /**
   * One row per writer credited for a verified direct or batch v2 tip
   * (lib/v2Earnings.ts), with that writer's share: the writer's list of
   * direct tips reads these (`activity.mineDirect`), so a co-author sees
   * their part of a split article's tip.
   */
  directTipCredits: defineTable({
    userId: v.id('users'),
    chainEpoch: v.string(),
    /** When the reader tipped: the tip row's `createdAt`. */
    at: v.number(),
    table: v.union(v.literal('tips'), v.literal('highlightTips')),
    tipId: v.union(v.id('tips'), v.id('highlightTips')),
    /** This writer's share of the net, in base units of `token`. */
    shareBaseUnits: v.string(),
    token: v.string(),
    /** This writer's share in US cents, as their earnings were credited. */
    shareCents: v.number(),
  })
    .index('by_user_epoch_at', ['userId', 'chainEpoch', 'at'])
    .index('by_tip', ['tipId']),
}
