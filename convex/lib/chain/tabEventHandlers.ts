/**
 * Handlers for Tab contract events (contracts/tab/src/events.rs;
 * docs/architecture/v2/03-tab-contract.md, section 3.9; 05-flows-and-admin.md,
 * sections 5.5 to 5.9; 06-app-integration.md, section 6.5).
 *
 * Each handler reads the stored, JSON-safe event and is idempotent. Ordering:
 *
 * - **Balance.** `Deposited`, `WithdrawStarted`, `WithdrawCancelled` and
 *   `Withdrawn` carry the absolute balance; `TabSettled` carries a debit. An
 *   absolute balance applies only when its event is newer than the last one
 *   applied, minus the debits of newer `TabSettled` events already seen. A
 *   debit older than the applied absolute balance is already included in it.
 *   Each applied debit keeps a `tabBalanceDebits` row until a balance covers
 *   it, so a replayed or re-dispatched `TabSettled` debits once, however
 *   many settlements came after it.
 * - **Status** (`OPEN`, `CLOSING`, `CLOSED`) follows the newest status event.
 *   The end of a withdrawal also closes the prepares from before it, by the
 *   time its ledger closed (`noteClosingEnd`).
 * - **Keys.** Revocation only lowers `valid_until` and never un-revokes, so
 *   `KeyRegistered` and `KeyRevoked` give the same result in either order.
 * - **Payments.** `paidOnChain` only grows (`max`), so a replayed or late
 *   `TabSettled` cannot lower it. The settler's own record of a settlement
 *   can arrive before or after the event; until the event's debit is
 *   applied, the paid amount stays reserved as `settledUnindexed`. An
 *   absolute balance from a later ledger than every unindexed payment of a
 *   pair already includes those debits, so it releases that reserve
 *   (`releaseIncludedReserves`); the late event then neither debits nor
 *   releases again.
 */
import { holdsPracticeMoney, matchPracticeGrant } from './practiceMatch'
import { StrKey } from '@stellar/stellar-sdk'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { syncCollectedCents } from './balanceFigures'
import { passkeyAccountOf } from '../passkey/accountOf'
import { readChainEnv } from './env'
import { fundingAppliedOf } from './fundingApplied'
import { isHexOfLength } from './ids'
import type { ChainEventHandler, IndexedEvent } from './indexerStore'
import { dropGrantedMove, recordMoneyMove } from './moneyMoves'
import { recordOutsideEvent, settledHere } from './tabOutside'
import type { DebitBudget } from './tabLedger'
import {
  adjustBaseUnitEarnings,
  applyPairPayment,
  applyPairSettlement,
  DEBIT_PRUNE_BATCH,
  debitsAfter,
  newDebitBudget,
  pruneBalanceDebits,
  recordBalanceDebit,
  insertTabAccount,
  noteClosingEnd,
  recordClaim,
  refreshSettleQueue,
  releaseIncludedReserves,
  resolveUnpaidPairs,
  tabAccountForReader,
  tabKey,
  tabVoucher,
  unblockAccountPairs,
  uniqueVerifiedUser,
  updateKeySettleBy,
} from './tabLedger'
import { listedBalanceContract } from './tokens'

type Data = Record<string, unknown>

class StoredEventError extends Error {}

const ZERO = BigInt(0)

function data(event: IndexedEvent): Data {
  const value = event.doc.data
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new StoredEventError(`${event.doc.type}: data is not a map`)
  }
  return value as Data
}

function address(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    !(StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))
  ) {
    throw new StoredEventError(`${field} is not an address`)
  }
  return value
}

function int(value: unknown, field: string): bigint {
  if (typeof value !== 'string' || !/^-?[0-9]+$/.test(value)) {
    throw new StoredEventError(`${field} is not an integer`)
  }
  return BigInt(value)
}

function u32(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new StoredEventError(`${field} is not a u32`)
  }
  return value
}

function hex32(value: unknown, field: string): string {
  if (typeof value !== 'string' || !isHexOfLength(value, 32)) {
    throw new StoredEventError(`${field} is not 32 bytes`)
  }
  return value
}

/** `TabSettled.by_writer`; unset on events stored without it. */
function optionalBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function passphrase(): string {
  return readChainEnv().passphrase
}

/** The reader's account in the contract and epoch the stored event names. */
function accountOfEvent(
  ctx: MutationCtx,
  doc: Doc<'chainEvents'>,
  readerAddress: string
): Promise<Doc<'tabAccounts'> | null> {
  return tabAccountForReader(ctx, {
    readerAddress,
    tabContractId: doc.contractId,
    chainEpoch: doc.chainEpoch,
  })
}

/**
 * The reader's account in the event's own balance contract and epoch. An
 * event never reaches an account of another contract. `Deposited` and
 * `KeyRegistered` (the events of `open_session`) create it for a reader whose
 * address exactly one user verified, or who is the reader of our own practice
 * grant in the same transaction (`practiceReader`); other events never
 * create one.
 */
async function accountFor(
  ctx: MutationCtx,
  event: IndexedEvent,
  reader: string,
  create: boolean
): Promise<Doc<'tabAccounts'> | null> {
  const existing = await accountOfEvent(ctx, event.doc, reader)
  if (existing || !create) return existing
  const userId =
    (await uniqueVerifiedUser(ctx, reader, passphrase()))?._id ??
    (await practiceReader(ctx, event, reader))
  if (!userId) return null
  return insertTabAccount(ctx, {
    network: event.doc.network,
    chainEpoch: event.doc.chainEpoch,
    userId,
    readerAddress: reader,
    tabContractId: event.doc.contractId,
    now: event.now,
  })
}

/**
 * The user of our own practice grant in this event's transaction. A first
 * grant and its account's deploy can land in one ledger, so the grant's
 * events can be read before the deploy is recorded and the address becomes
 * the user's verified one. The grant's row names the user: the server chose
 * the address, signed the transaction and stored its hash before the send.
 * Null when the address is no longer that user's passkey account, or when
 * any user has it as their address already. It gives the reader no verified
 * address: no tip is accepted before the deploy is recorded.
 */
async function practiceReader(
  ctx: MutationCtx,
  event: IndexedEvent,
  reader: string
): Promise<Id<'users'> | null> {
  if (!holdsPracticeMoney(event.doc.contractId)) return null
  const grant = await ctx.db
    .query('practiceGrants')
    .withIndex('by_tx_hash', (q) => q.eq('txHash', event.doc.txHash))
    .first()
  if (!grant || grant.kind !== 'session' || grant.reader !== reader) return null
  const taken = await ctx.db
    .query('users')
    .withIndex('by_stellar_address', (q) => q.eq('stellarAddress', reader))
    .first()
  if (taken && taken._id !== grant.userId) return null
  const account = await passkeyAccountOf(ctx, grant.userId, passphrase())
  return account?.contractId === reader ? grant.userId : null
}

/**
 * Patch for an absolute balance, or null when a newer one is applied. The
 * balance is the event's, less every debit applied after the event
 * (`debitsAfter`): those happened on chain later.
 */
async function absoluteBalance(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  event: IndexedEvent,
  balance: bigint
): Promise<
  | { applied: true; patch: Partial<Doc<'tabAccounts'>> }
  | { applied: false; patch: Partial<Doc<'tabAccounts'>> | null }
> {
  const eventId = event.doc.eventId
  if (account.balanceEventId && account.balanceEventId >= eventId) {
    return { applied: false, patch: null }
  }
  // Older than a balance already waiting for a reconciliation: that one
  // or the reconciliation sets the balance, so read nothing.
  if (
    account.reconcileRequired &&
    eventId <= account.reconcileRequired.eventId
  ) {
    return { applied: false, patch: null }
  }
  const debits = await debitsAfter(ctx, account, eventId, event.budget)
  if (debits === null) {
    // Too many later debits to read in one transaction. Apply nothing:
    // the account waits for a newer absolute balance or a reconciliation
    // against the contract, and takes no tab tip meanwhile.
    console.error(
      JSON.stringify({
        code: 'CHAIN_TAB_RECONCILE_REQUIRED',
        tabAccountId: String(account._id),
        eventId,
        ledger: event.doc.ledger,
      })
    )
    // The mark names the newest balance not applied (this one: an older
    // mark returned above), so a balance between the two cannot clear it.
    return {
      applied: false,
      patch: {
        reconcileRequired: {
          eventId,
          ledger: event.doc.ledger,
          since: account.reconcileRequired?.since ?? event.now,
        },
      },
    }
  }
  return {
    applied: true,
    patch: {
      balanceEventId: eventId,
      balanceLedger: event.doc.ledger,
      settledSinceBalance: account.settledSinceBalance.filter(
        (s) => s.eventId > eventId
      ),
      confirmedBalance: (balance - debits).toString(),
      // A newer balance than the one that could not be applied replaces it.
      ...(account.reconcileRequired &&
      account.reconcileRequired.eventId < eventId
        ? { reconcileRequired: undefined }
        : {}),
    },
  }
}

/**
 * Applies an absolute balance event's patches, deletes the debit rows it
 * covers, then releases the reserve of settlements that balance already
 * includes (`releaseIncludedReserves`).
 */
async function applyAbsolute(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  event: IndexedEvent,
  balance: bigint,
  status: Partial<Doc<'tabAccounts'>>,
  /** Written only when this balance is applied. */
  extra: Partial<Doc<'tabAccounts'>> | null = null
): Promise<void> {
  const absolute = await absoluteBalance(ctx, account, event, balance)
  await patchAccount(
    ctx,
    account,
    event.now,
    absolute.patch,
    status,
    absolute.applied ? extra : null
  )
  if (absolute.applied) {
    await pruneBalanceDebits(
      ctx,
      account._id,
      event.doc.eventId,
      undefined,
      event.budget
    )
    await releaseIncludedReserves(ctx, account._id, {
      now: event.now,
      eventId: event.doc.eventId,
    })
  }
}

/**
 * Patch for a `TabSettled` debit, or null when it is already counted
 * (`recordBalanceDebit`: older than the applied balance, or applied once).
 */
async function balanceDebit(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  event: IndexedEvent,
  gross: bigint
): Promise<Partial<Doc<'tabAccounts'>> | null> {
  if (
    !(await recordBalanceDebit(
      ctx,
      account,
      event.doc.eventId,
      gross,
      event.now,
      event.budget
    ))
  ) {
    return null
  }
  return {
    confirmedBalance: (BigInt(account.confirmedBalance) - gross).toString(),
  }
}

/** Patch for a status change, or an empty patch when a newer one is applied. */
function statusChange(
  account: Doc<'tabAccounts'>,
  eventId: string,
  status: Doc<'tabAccounts'>['status'],
  withdrawUnlockLedger?: number
): Partial<Doc<'tabAccounts'>> {
  if (account.statusEventId && account.statusEventId >= eventId) return {}
  return { status, statusEventId: eventId, withdrawUnlockLedger }
}

async function patchAccount(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  now: number,
  ...patches: Array<Partial<Doc<'tabAccounts'>> | null>
): Promise<void> {
  const merged = Object.assign({}, ...patches.filter(Boolean))
  if (Object.keys(merged).length === 0) return
  await ctx.db.patch(account._id, { ...merged, updatedAt: now })
}

const deposited: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[1], 'reader')
  const d = data(event)
  const balance = int(d.balance_after, 'balance_after')
  int(d.amount, 'amount')
  const account = await accountFor(ctx, event, reader, true)
  if (!account) return 'orphan'
  await applyAbsolute(
    ctx,
    account,
    event,
    balance,
    statusChange(account, event.doc.eventId, 'OPEN', undefined)
  )
  await unblockAccountPairs(ctx, account._id, event.now, event.doc.eventId)
  await recordMoneyMove(ctx, account, event.doc)
  return 'done'
}

const withdrawStarted: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[1], 'reader')
  const d = data(event)
  const balance = int(d.balance, 'balance')
  const unlock = u32(d.unlock_ledger, 'unlock_ledger')
  const account = await accountFor(ctx, event, reader, false)
  if (!account) return 'orphan'
  await applyAbsolute(
    ctx,
    account,
    event,
    balance,
    statusChange(account, event.doc.eventId, 'CLOSING', unlock)
  )
  return 'done'
}

const withdrawCancelled: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[1], 'reader')
  const balance = int(data(event).balance, 'balance')
  const account = await accountFor(ctx, event, reader, false)
  if (!account) return 'orphan'
  await applyAbsolute(
    ctx,
    account,
    event,
    balance,
    statusChange(account, event.doc.eventId, 'OPEN', undefined)
  )
  await noteClosingEnd(
    ctx,
    account,
    event.doc.ledgerCloseTime,
    event.now,
    event.budget
  )
  return 'done'
}

const withdrawn: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[1], 'reader')
  int(data(event).amount, 'amount')
  const account = await accountFor(ctx, event, reader, false)
  if (!account) return 'orphan'
  // `withdraw` pays the balance less the unspent gift; the gift stays.
  const gift = BigInt(account.gift ?? '0')
  await applyAbsolute(
    ctx,
    account,
    event,
    gift,
    statusChange(
      account,
      event.doc.eventId,
      gift > ZERO ? 'OPEN' : 'CLOSED',
      undefined
    ),
    { balanceFromGiftEventId: event.doc.eventId }
  )
  await noteClosingEnd(
    ctx,
    account,
    event.doc.ledgerCloseTime,
    event.now,
    event.budget
  )
  await resolveUnpaidPairs(ctx, account._id, event.doc.ledger, event.now)
  await recordMoneyMove(ctx, account, event.doc)
  return 'done'
}

const keyRegistered: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[1], 'reader')
  const d = data(event)
  const keyId = u32(d.key_id, 'key_id')
  const publicKey = hex32(d.public_key, 'public_key')
  const validUntil = u32(d.valid_until, 'valid_until')
  const spendLimit = int(d.spend_limit, 'spend_limit')
  const account = await accountFor(ctx, event, reader, true)
  if (!account) return 'orphan'
  const declared = account.pendingKeys.find((k) => k.publicKey === publicKey)
  const key = await tabKey(ctx, account._id, keyId)
  if (key?.registeredEventId) return 'done'
  if (key) {
    // `KeyRevoked` arrived first: keep the revocation and the lower expiry.
    await ctx.db.patch(key._id, {
      publicKey,
      spendLimit: spendLimit.toString(),
      validUntilLedger: Math.min(key.validUntilLedger, validUntil),
      extractable: declared?.extractable ?? key.extractable,
      registeredEventId: event.doc.eventId,
      updatedAt: event.now,
    })
  } else {
    await ctx.db.insert('tabSessionKeys', {
      network: event.doc.network,
      chainEpoch: event.doc.chainEpoch,
      tabAccountId: account._id,
      keyId,
      publicKey,
      validUntilLedger: validUntil,
      spendLimit: spendLimit.toString(),
      spentOnChain: '0',
      acceptedTotal: '0',
      revoked: false,
      // A key registered outside the declaration paths has unknown extractability.
      extractable: declared?.extractable ?? false,
      registeredEventId: event.doc.eventId,
      createdAt: event.now,
      updatedAt: event.now,
    })
  }
  if (declared) {
    await ctx.db.patch(account._id, {
      pendingKeys: account.pendingKeys.filter((k) => k.publicKey !== publicKey),
      updatedAt: event.now,
    })
  } else if (!(await practiceGrantKey(ctx, event, reader, publicKey))) {
    // The app declares every key before the reader registers it. A practice
    // grant registers its device key in the grant's own transaction, so its
    // grant row declares it.
    await recordOutsideEvent(ctx, event, {
      kind: 'key_undeclared',
      tabAccountId: account._id,
      keyId,
    })
  }
  return 'done'
}

/**
 * Whether a registered key is the device key of this deployment's practice
 * grant: an event of the contract the treasury grants on, with a
 * `practiceGrants` row of its transaction hash, for the same reader and the
 * same device public key. The treasury's `grant_session` or `grant_gift`
 * registers that key itself, so the client never declares it in
 * `pendingKeys`.
 */
async function practiceGrantKey(
  ctx: Parameters<ChainEventHandler>[0],
  event: Parameters<ChainEventHandler>[1],
  reader: string,
  publicKey: string
): Promise<boolean> {
  if (!holdsPracticeMoney(event.doc.contractId)) return false
  const key = publicKey.toLowerCase()
  const rows = ctx.db
    .query('practiceGrants')
    .withIndex('by_tx_hash', (q) => q.eq('txHash', event.doc.txHash))
  for await (const row of rows) {
    if (row.reader === reader && row.devicePublicKey?.toLowerCase() === key) {
      return true
    }
  }
  return false
}

const keyRevoked: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[1], 'reader')
  const d = data(event)
  const keyId = u32(d.key_id, 'key_id')
  const validUntil = u32(d.valid_until, 'valid_until')
  const account = await accountFor(ctx, event, reader, false)
  if (!account) return 'orphan'
  const key = await tabKey(ctx, account._id, keyId)
  if (key) {
    await ctx.db.patch(key._id, {
      revoked: true,
      validUntilLedger: Math.min(key.validUntilLedger, validUntil),
      updatedAt: event.now,
    })
    await updateKeySettleBy(
      ctx,
      account._id,
      keyId,
      Math.min(key.validUntilLedger, validUntil),
      event.now
    )
  } else {
    await ctx.db.insert('tabSessionKeys', {
      network: event.doc.network,
      chainEpoch: event.doc.chainEpoch,
      tabAccountId: account._id,
      keyId,
      validUntilLedger: validUntil,
      spendLimit: '0',
      spentOnChain: '0',
      acceptedTotal: '0',
      revoked: true,
      extractable: false,
      createdAt: event.now,
      updatedAt: event.now,
    })
  }
  return 'done'
}

const tabSettled: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[1], 'reader')
  const writer = address(event.doc.topics[2], 'writer')
  const d = data(event)
  const keyId = u32(d.key_id, 'key_id')
  const cumulative = int(d.cumulative, 'cumulative')
  const paidAfter = int(d.paid_after, 'paid_after')
  const gross = int(d.gross, 'gross')
  int(d.fee, 'fee')
  hex32(d.receipts_root, 'receipts_root')
  const byWriter = optionalBool(d.by_writer)
  const account = await accountFor(ctx, event, reader, false)
  if (!account) {
    await recordOutsideEvent(ctx, event, {
      kind: 'settled_no_account',
      keyId,
      gross,
      cumulative,
      byWriter,
    })
    return 'orphan'
  }
  const debit = await balanceDebit(ctx, account, event, gross)
  await patchAccount(ctx, account, event.now, debit)
  // The gift's debit is recorded whether or not the balance's applied: a
  // settlement older than the balance is in the balance, not in the gift.
  await giftDebit(ctx, account._id, event, keyId, gross)

  const voucher = await tabVoucher(ctx, account._id, keyId, writer)
  // A voucher accepted outside this deployment: the balance is still applied.
  if (!voucher) {
    await recordOutsideEvent(ctx, event, {
      kind: 'settled_no_voucher',
      tabAccountId: account._id,
      keyId,
      gross,
      cumulative,
      byWriter,
    })
    return 'orphan'
  }
  // `submitTabTip` stores the cumulative in the mutation that countersigns
  // it, so no voucher of this deployment settles above it.
  const accepted = BigInt(voucher.cumulative)
  await applyPairSettlement(ctx, {
    voucherId: voucher._id,
    paidAfter,
    cumulative,
    eventId: event.doc.eventId,
    indexedGross: gross,
    sourceLedger: event.doc.ledger,
    now: event.now,
  })
  if (cumulative > accepted) {
    await recordOutsideEvent(ctx, event, {
      kind: 'settled_above_accepted',
      tabAccountId: account._id,
      keyId,
      gross,
      cumulative,
      acceptedCumulative: accepted,
      byWriter,
    })
  } else if (
    byWriter === false &&
    // The voucher as it was before this event: a settlement that is open
    // for it keeps its link until the settler records the outcome.
    !(await settledHere(ctx, event.doc, voucher))
  ) {
    await recordOutsideEvent(ctx, event, {
      kind: 'settled_not_sent',
      tabAccountId: account._id,
      keyId,
      gross,
      cumulative,
      acceptedCumulative: accepted,
      byWriter,
    })
  }
  return 'done'
}

/**
 * Every settlement is recorded, one `tabGiftDebits` row per event with its
 * key, so a re-dispatch counts once and a key marked as granted later (its
 * `SessionGranted` handled after the settlement, or a reconciliation) still
 * has its settlements counted. Only a granted key's settlement spends the
 * gift (two pots).
 */
async function giftDebit(
  ctx: MutationCtx,
  tabAccountId: Doc<'tabAccounts'>['_id'],
  event: { doc: { eventId: string }; now: number },
  keyId: number,
  gross: bigint
): Promise<void> {
  const eventId = event.doc.eventId
  const existing = await ctx.db
    .query('tabGiftDebits')
    .withIndex('by_account_event', (q) =>
      q.eq('tabAccountId', tabAccountId).eq('eventId', eventId)
    )
    .first()
  if (existing) return
  const granted = (await tabKey(ctx, tabAccountId, keyId))?.granted === true
  await ctx.db.insert('tabGiftDebits', {
    tabAccountId,
    eventId,
    gross: gross.toString(),
    keyId,
    applied: granted,
    createdAt: event.now,
  })
  if (granted)
    await applyGiftDebit(ctx, tabAccountId, eventId, gross, event.now)
}

/**
 * Applies one granted settlement to the gift: the stored gift is lowered
 * when the settlement is newer than the gift event that set it (an older
 * one is in that event's `gift_after`). A balance that `Withdrawn` set from
 * the gift did not know it either, and is lowered too (its own balance debit
 * was skipped as older than that balance).
 */
async function applyGiftDebit(
  ctx: MutationCtx,
  tabAccountId: Doc<'tabAccounts'>['_id'],
  eventId: string,
  gross: bigint,
  now: number
): Promise<void> {
  const account = await ctx.db.get(tabAccountId)
  if (!account) return
  const patch: Partial<Doc<'tabAccounts'>> = {}
  if (
    account.balanceFromGiftEventId &&
    account.balanceEventId === account.balanceFromGiftEventId &&
    eventId < account.balanceFromGiftEventId
  ) {
    const balance = BigInt(account.confirmedBalance) - gross
    patch.confirmedBalance = (balance > ZERO ? balance : ZERO).toString()
  }
  if (!account.giftEventId || eventId > account.giftEventId) {
    const gift = BigInt(account.gift ?? '0') - gross
    patch.gift = (gift > ZERO ? gift : ZERO).toString()
  }
  if (Object.keys(patch).length === 0) return
  await ctx.db.patch(tabAccountId, { ...patch, updatedAt: now })
}

/**
 * A key just marked as granted: its settlements indexed before the mark
 * count against the gift now, once each.
 */
export async function applyPendingGiftDebits(
  ctx: MutationCtx,
  tabAccountId: Doc<'tabAccounts'>['_id'],
  keyId: number,
  now: number
): Promise<void> {
  const pending = ctx.db
    .query('tabGiftDebits')
    .withIndex('by_account_key', (q) =>
      q.eq('tabAccountId', tabAccountId).eq('keyId', keyId).eq('applied', false)
    )
  for await (const row of pending) {
    await ctx.db.patch(row._id, { applied: true })
    await applyGiftDebit(ctx, tabAccountId, row.eventId, BigInt(row.gross), now)
  }
}

/**
 * Granted debits recorded after `eventId`, every one of them. The read is
 * bounded by the transaction's read limit: past it the mutation fails and
 * is retried, it never sums part of the rows.
 */
export async function giftDebitsAfter(
  ctx: MutationCtx,
  tabAccountId: Doc<'tabAccounts'>['_id'],
  eventId: string
): Promise<bigint> {
  let sum = ZERO
  const rows = ctx.db
    .query('tabGiftDebits')
    .withIndex('by_account_event', (q) =>
      q.eq('tabAccountId', tabAccountId).gt('eventId', eventId)
    )
  for await (const r of rows) {
    if (r.applied !== false) sum += BigInt(r.gross)
  }
  return sum
}

/**
 * Deletes the gift debit rows at or before `throughEventId`, the account's
 * `giftEventId`: that gift event's `gift_after`, or the contract's gift a
 * reconciliation read, already holds them, and nothing reads them again.
 *
 * - `giftDebitsAfter` reads only rows after the gift event it is given, and
 *   is given only gift events newer than `giftEventId` (`giftFromEvent`), or
 *   the reconciliation ledger that becomes `giftEventId`.
 * - `applyGiftDebit` lowers the gift only for a settlement newer than
 *   `giftEventId`, so an applied row or a pending one (a key marked later)
 *   at or before it changes no gift.
 * - A settlement event handled again after its row is gone is recorded
 *   again. That happens only on a re-dispatch, and an event handled for
 *   the first time after a newer one of the reader fences the account until
 *   a reconciliation (`handledAfter`, the account's `lastEventId`).
 *
 * At most `DEBIT_PRUNE_BATCH` per call, within the mutation's delete
 * budget; rows left over go with a later gift event or reconciliation.
 */
export async function pruneGiftDebits(
  ctx: MutationCtx,
  tabAccountId: Doc<'tabAccounts'>['_id'],
  throughEventId: string,
  budget: DebitBudget = newDebitBudget()
): Promise<number> {
  const take = Math.max(0, Math.min(DEBIT_PRUNE_BATCH, budget.deletes))
  if (take === 0) return 0
  const rows = await ctx.db
    .query('tabGiftDebits')
    .withIndex('by_account_event', (q) =>
      q.eq('tabAccountId', tabAccountId).lte('eventId', throughEventId)
    )
    .take(take)
  for (const row of rows) await ctx.db.delete(row._id)
  budget.deletes -= rows.length
  return rows.length
}

/**
 * A gift event's absolute `gift_after` less the granted debits after it,
 * unless a newer gift event or a reconciliation already set the gift
 * (events can arrive out of order).
 */
async function giftFromEvent(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  event: { doc: { eventId: string } },
  giftAfter: bigint
): Promise<Partial<Doc<'tabAccounts'>> | null> {
  if (account.giftEventId && event.doc.eventId <= account.giftEventId) {
    return null
  }
  const after =
    giftAfter - (await giftDebitsAfter(ctx, account._id, event.doc.eventId))
  return {
    gift: (after > ZERO ? after : ZERO).toString(),
    giftEventId: event.doc.eventId,
  }
}

/** Sets the gift from a gift event, then prunes the debits it holds. */
async function setGiftFromEvent(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  event: IndexedEvent,
  giftAfter: bigint
): Promise<void> {
  const patch = await giftFromEvent(ctx, account, event, giftAfter)
  await patchAccount(ctx, account, event.now, patch)
  if (patch) {
    await pruneGiftDebits(ctx, account._id, event.doc.eventId, event.budget)
  }
}

/** Checks a grant event against the server's grant record. */
async function checkGrant(
  ctx: Parameters<ChainEventHandler>[0],
  event: Parameters<ChainEventHandler>[1],
  name: 'session_granted' | 'gift_granted',
  reader: string,
  amount: bigint,
  keyId?: number
): Promise<void> {
  await matchPracticeGrant(ctx, {
    event: name,
    eventId: event.doc.eventId,
    txHash: event.doc.txHash,
    ledger: event.doc.ledger,
    funder: address(event.doc.topics[1], 'funder'),
    reader,
    amount,
    ...(keyId !== undefined ? { keyId } : {}),
    contractId: event.doc.contractId,
    now: event.now,
  })
}

/**
 * `SessionGranted`: the gift, and the key it registered spends gift only.
 * From `grant_session` (a first grant) or `grant_gift` with a new key (an
 * amount of 0 when it keys an unspent gift); `gift_after` is absolute, so
 * neither counts the gift twice.
 */
/** Marks the account as one a grant reached (`grantSeenAt`), once. */
async function markGrantSeen(
  ctx: Parameters<ChainEventHandler>[0],
  account: Doc<'tabAccounts'>,
  now: number
): Promise<void> {
  if (account.grantSeenAt === undefined) {
    await ctx.db.patch(account._id, { grantSeenAt: now })
  }
}

const sessionGranted: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[2], 'reader')
  const d = data(event)
  const keyId = u32(d.key_id, 'key_id')
  const giftAfter = int(d.gift_after, 'gift_after')
  const amount = int(d.amount, 'amount')
  int(d.spend_limit, 'spend_limit')
  // Before the account: a grant to a reader with no tab account is checked too.
  await checkGrant(ctx, event, 'session_granted', reader, amount, keyId)
  const account = await accountFor(ctx, event, reader, true)
  if (!account) return 'orphan'
  await markGrantSeen(ctx, account, event.now)
  await setGiftFromEvent(ctx, account, event, giftAfter)
  await dropGrantedMove(ctx, account, event.doc)
  const key = await tabKey(ctx, account._id, keyId)
  // `KeyRegistered` comes first in the same transaction, so in chain order
  // the row exists. Without it the key cannot be marked: fence the account
  // until a reconciliation reads the mark from the contract.
  if (!key) {
    await fence(ctx, account, 'grant_without_key', event.now)
    return 'orphan'
  }
  if (!key.granted) {
    await ctx.db.patch(key._id, { granted: true, updatedAt: event.now })
    await applyPendingGiftDebits(ctx, account._id, keyId, event.now)
  }
  return 'done'
}

/** `GiftGranted`: practice money added to a raised key (`GrantKeyRaised`). */
const giftGranted: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[2], 'reader')
  const d = data(event)
  const giftAfter = int(d.gift_after, 'gift_after')
  const amount = int(d.amount, 'amount')
  await checkGrant(ctx, event, 'gift_granted', reader, amount)
  const account = await accountFor(ctx, event, reader, true)
  if (!account) return 'orphan'
  await markGrantSeen(ctx, account, event.now)
  await setGiftFromEvent(ctx, account, event, giftAfter)
  await dropGrantedMove(ctx, account, event.doc)
  return 'done'
}

/**
 * `GrantKeyRaised`: `grant_gift` raised a live granted key's cap. The event
 * carries the new cap, so applying it twice is harmless; the cap only rises.
 */
const grantKeyRaised: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[1], 'reader')
  const d = data(event)
  const keyId = u32(d.key_id, 'key_id')
  const spendLimit = int(d.spend_limit, 'spend_limit')
  const account = await accountFor(ctx, event, reader, false)
  if (!account) return 'orphan'
  await markGrantSeen(ctx, account, event.now)
  const key = await tabKey(ctx, account._id, keyId)
  if (!key) return 'orphan'
  if (spendLimit > BigInt(key.spendLimit)) {
    await ctx.db.patch(key._id, {
      spendLimit: spendLimit.toString(),
      updatedAt: event.now,
    })
  }
  return 'done'
}

/** `VoucherSkipped.reason` codes (section 3.9). */
export const SKIP_REASONS = {
  1: 'KEY_UNKNOWN',
  2: 'KEY_EXPIRED',
  3: 'STALE',
  4: 'SHORTFALL',
  5: 'NOT_ACCEPTED',
} as const

const voucherSkipped: ChainEventHandler = async (ctx, event) => {
  const reader = address(event.doc.topics[1], 'reader')
  const writer = address(event.doc.topics[2], 'writer')
  const d = data(event)
  const keyId = u32(d.key_id, 'key_id')
  const cumulative = int(d.cumulative, 'cumulative')
  const code = u32(d.reason, 'reason')
  const reason =
    SKIP_REASONS[code as keyof typeof SKIP_REASONS] ?? ('UNKNOWN' as const)
  const account = await accountFor(ctx, event, reader, false)
  if (!account) return 'orphan'
  const voucher = await tabVoucher(ctx, account._id, keyId, writer)
  if (!voucher) return 'orphan'
  if (!voucher.lastSkipEventId || voucher.lastSkipEventId < event.doc.eventId) {
    await ctx.db.patch(voucher._id, {
      lastSkipReason: reason,
      lastSkipEventId: event.doc.eventId,
      updatedAt: event.now,
    })
  }
  if (reason === 'SHORTFALL') {
    await applyPairPayment(ctx, voucher._id, {
      shortfallUpTo: cumulative,
      now: event.now,
    })
    // Nothing more can settle until the reader deposits.
    const fresh = (await ctx.db.get(account._id))!
    if (!fresh.balanceEventId || fresh.balanceEventId < event.doc.eventId) {
      await refreshSettleQueue(ctx, voucher._id, event.now, { block: true })
    }
  }
  if (reason === 'KEY_EXPIRED' || reason === 'KEY_UNKNOWN') {
    await resolveUnpaidPairs(ctx, account._id, event.doc.ledger, event.now)
  }
  return 'done'
}

const claimed: ChainEventHandler = async (ctx, event) => {
  const recipient = address(event.doc.topics[1], 'recipient')
  const amount = int(data(event).amount, 'amount')
  // The token of the contract that paid, never of another one the settings
  // name: the amount is in that token's base units.
  const token = listedBalanceContract(event.doc.contractId)?.tokenContractId
  if (!token) return 'pending'
  // A relink after dispatch changes neither the destination nor the writer
  // credited for this exact transaction.
  const withdrawal = await ctx.db
    .query('tabWithdrawals')
    .withIndex('by_contract_tx', (q) =>
      q
        .eq('chainEpoch', event.doc.chainEpoch)
        .eq('tabContractId', event.doc.contractId)
        .eq('txHash', event.doc.txHash)
    )
    .filter((q) =>
      q.and(
        q.eq(q.field('dispatched'), true),
        q.eq(q.field('address'), recipient),
        q.eq(q.field('token'), token)
      )
    )
    .first()
  const userId =
    withdrawal?.userId ??
    (await uniqueVerifiedUser(ctx, recipient, passphrase()))?._id
  // The treasury, or an address no single user verified.
  if (!userId) return 'orphan'
  // Once per event: a re-dispatch, replay or rebuilt event row finds the
  // record and adds nothing.
  const recorded = await recordClaim(ctx, {
    doc: event.doc,
    recipient,
    userId,
    token,
    amount,
    source: 'applied',
    now: event.now,
  })
  if (!recorded) return 'done'
  await adjustBaseUnitEarnings(ctx, {
    userId,
    token,
    collected: amount,
    now: event.now,
  })
  // The collected cents follow the collected base units, so collected and
  // ready stay exact at any history length.
  await syncCollectedCents(ctx, userId, token, event.now)
  return 'done'
}

/** Registered in `EVENT_HANDLERS` (`indexerStore.ts`). */
export const TAB_EVENT_HANDLERS: Readonly<Record<string, ChainEventHandler>> = {
  'tab:deposited': deposited,
  // The receipt stays in chainEvents for reconciliation, even when the
  // deposit is on another indexer page. Only deposited applies the add.
  'tab:funding_applied': async (_, { doc }) =>
    fundingAppliedOf(doc) ? 'done' : 'error',
  'tab:key_registered': keyRegistered,
  'tab:key_revoked': keyRevoked,
  'tab:tab_settled': tabSettled,
  'tab:voucher_skipped': voucherSkipped,
  'tab:claimed': claimed,
  'tab:withdraw_started': withdrawStarted,
  'tab:withdraw_cancelled': withdrawCancelled,
  'tab:withdrawn': withdrawn,
  'tab:session_granted': sessionGranted,
  'tab:gift_granted': giftGranted,
  'tab:grant_key_raised': grantKeyRaised,
}

async function fence(
  ctx: MutationCtx,
  account: Doc<'tabAccounts'>,
  reason: string,
  now: number
): Promise<void> {
  if (account.orderFence) return
  console.error(
    JSON.stringify({
      code: 'CHAIN_TAB_ORDER_FENCE',
      tabAccountId: String(account._id),
      reason,
    })
  )
  await ctx.db.patch(account._id, {
    // Undated: the cron dates it when it first sees it (due at once).
    orderFence: { since: now, reason },
    updatedAt: now,
  })
}

/**
 * Fences the tab account a stored Tab event belongs to (`accountReader`)
 * and returns its reader, or null when there is no such account. Used
 * where events may reach the handlers out of chain order (an operator
 * backfill).
 */
export async function fenceEventAccount(
  ctx: MutationCtx,
  doc: Doc<'chainEvents'>,
  reason: string,
  now: number
): Promise<string | null> {
  const reader = accountReader(doc)
  if (!reader) return null
  const account = await accountOfEvent(ctx, doc, reader)
  if (!account) return null
  await fence(ctx, account, reason, now)
  return reader
}

/**
 * Before an `error` row of a Tab event is dispatched again: its account is
 * fenced (`handler_error`), also when the error is older than the fence on
 * handler errors. An account already fenced keeps its fence and gets its
 * automatic reconciliation tries back (`autoTries`), due at once, since the
 * retry may be what lets a reconciliation finish. A try that still runs
 * keeps its hold. Returns the reader, or null when there
 * is no such account.
 */
export async function fenceForRetry(
  ctx: MutationCtx,
  doc: Doc<'chainEvents'>,
  now: number
): Promise<string | null> {
  const reader = accountReader(doc)
  if (!reader) return null
  const account = await accountOfEvent(ctx, doc, reader)
  if (!account) return null
  if (account.orderFence) {
    const { since, reason, autoRunUntil, autoRunStart } = account.orderFence
    await ctx.db.patch(account._id, {
      // Undated, so due at once; a try that still runs keeps its hold.
      orderFence: {
        since,
        reason,
        ...(autoRunUntil !== undefined ? { autoRunUntil } : {}),
        ...(autoRunStart !== undefined ? { autoRunStart } : {}),
      },
      updatedAt: now,
    })
  } else {
    await fence(ctx, account, 'handler_error', now)
  }
  return reader
}

/** The reader a Tab event names: second topic, third for grant events. */
export function eventReader(doc: Doc<'chainEvents'>): string | null {
  const name = eventName(doc)
  const grant = name === 'session_granted' || name === 'gift_granted'
  const raw = doc.topics[grant ? 2 : 1]
  return typeof raw === 'string' &&
    (StrKey.isValidEd25519PublicKey(raw) || StrKey.isValidContract(raw))
    ? raw
    : null
}

/**
 * The reader whose tab account a Tab event changes: `eventReader`, except
 * for `claimed`, whose address is a writer's and changes no tab account.
 */
export function accountReader(doc: Doc<'chainEvents'>): string | null {
  return eventName(doc) === 'claimed' ? null : eventReader(doc)
}

/**
 * The event's name: its type, or for an undecodable event whose topics
 * decoded, the first topic.
 */
function eventName(doc: Doc<'chainEvents'>): string {
  return doc.type === 'undecodable' && typeof doc.topics[0] === 'string'
    ? doc.topics[0]
    : doc.type
}

/** The latest position already recorded on this account, including before lastEventId existed. */
export function recordedEventId(
  account: Doc<'tabAccounts'>
): string | undefined {
  if (account.lastEventId !== undefined) return account.lastEventId
  let latest: string | undefined
  const include = (eventId: string | undefined) => {
    if (eventId !== undefined && (latest === undefined || eventId > latest)) {
      latest = eventId
    }
  }
  include(account.balanceEventId)
  include(account.giftEventId)
  include(account.statusEventId)
  include(account.reconcileRequired?.eventId)
  for (const debit of account.settledSinceBalance) include(debit.eventId)
  return latest
}

/**
 * Before a Tab event is handled: whether a newer event of the same reader
 * account was handled already (`tabAccounts.lastEventId`, the account's
 * high-water mark). Handling this one now is then out of chain order. The
 * account is looked up in the event's epoch, so ids from before a testnet
 * reset never compare.
 */
export async function handledAfter(
  ctx: MutationCtx,
  doc: Doc<'chainEvents'>
): Promise<boolean> {
  const reader = accountReader(doc)
  if (!reader) return false
  const account = await accountOfEvent(ctx, doc, reader)
  const latest = account && recordedEventId(account)
  return latest != null && doc.eventId < latest
}

/**
 * After a Tab event's handler ran (any result but `pending`, which ran no
 * handler): fences the account when the event was handled out of chain
 * order (`out_of_order`) or its handler threw (`handler_error`: part of its
 * writes may stand, and later events go on applying), then raises the
 * account's high-water mark to this event.
 */
export async function afterTabEvent(
  ctx: MutationCtx,
  doc: Doc<'chainEvents'>,
  result: 'done' | 'orphan' | 'error',
  outOfOrder: boolean,
  now: number
): Promise<void> {
  const reader = accountReader(doc)
  if (!reader) return
  const account = await accountOfEvent(ctx, doc, reader)
  if (!account) return
  if (result === 'error') await fence(ctx, account, 'handler_error', now)
  else if (outOfOrder) await fence(ctx, account, 'out_of_order', now)
  const recorded = recordedEventId(account)
  const latest =
    recorded !== undefined && recorded > doc.eventId ? recorded : doc.eventId
  if (latest !== account.lastEventId) {
    await ctx.db.patch(account._id, { lastEventId: latest })
  }
}
