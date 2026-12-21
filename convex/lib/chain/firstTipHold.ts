/**
 * A newcomer's held first tip (`convex/firstTips.ts`): its receipt, the
 * voucher payload its signature covers, and the user's live hold.
 *
 * The receipt is fixed for a fresh account: key 0, seq 1, cumulative before
 * 0. The voucher binds a future state (the Tab, the network, the reader, the
 * writer, key 0 and its public key, the cumulative and the receipts root),
 * so a signature made before the gift lands is the one the acceptance
 * verifies once the gift and the account are indexed.
 */
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { hexToBytes } from './ids'
import {
  networkIdOf,
  receiptLeafHex,
  receiptsRootHex,
  voucherPayloadBytes,
  type StoredReceipt,
} from './voucher'

/** A hold not accepted within this time fails. */
export const HOLD_LIFE_MS = 10 * 60_000
/** Holds one user may make per UTC day. */
export const HOLDS_PER_DAY = 3
/** The first tip a hold takes: $1. */
export const HELD_TIP_CENTS = 100
/** The key a fresh account's first grant registers. */
export const HELD_KEY_ID = 0
/** A fresh account's first receipt to a writer. */
export const HELD_SEQ = 1
/**
 * How many times Quilltip itself asks again for a held tip's first gift
 * that the network did not queue, within the hold's life.
 */
export const HOLD_GIFT_ASKS = 3

export type HoldRow = Doc<'firstTipHolds'>

/**
 * True when `FIRST_TIP_HOLD_ENABLED=true` on this deployment. Off by
 * default: `firstTips.hold` and `firstTips.sign` then refuse, and the
 * scheduled checks do nothing.
 */
export function firstTipHoldsEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.FIRST_TIP_HOLD_ENABLED?.trim() === 'true'
}

/** The receipt a hold fixes. */
export function heldReceipt(
  hold: Pick<
    HoldRow,
    'amount' | 'articleKey' | 'clientRef' | 'contentHash' | 'highlightId'
  >
): StoredReceipt {
  return {
    amount: hold.amount,
    articleId: hold.articleKey,
    clientRef: hold.clientRef,
    contentHash: hold.contentHash,
    cumulativeAfter: hold.amount,
    highlightId: hold.highlightId,
    seq: HELD_SEQ,
  }
}

/** The one leaf of the pair after the held receipt. */
export function heldLeafHashes(
  hold: Parameters<typeof heldReceipt>[0]
): string[] {
  return [receiptLeafHex(heldReceipt(hold))]
}

/** The voucher payload the device key signs for a hold. */
export function heldPayload(
  hold: Parameters<typeof heldReceipt>[0] &
    Pick<
      HoldRow,
      'tabContractId' | 'reader' | 'writerAddress' | 'devicePublicKey'
    >,
  passphrase: string
): Uint8Array {
  return voucherPayloadBytes({
    tab: hold.tabContractId,
    networkId: networkIdOf(passphrase),
    reader: hold.reader,
    writer: hold.writerAddress,
    keyId: HELD_KEY_ID,
    publicKey: hexToBytes(hold.devicePublicKey),
    cumulative: BigInt(hold.amount),
    receiptsRoot: hexToBytes(receiptsRootHex(heldLeafHashes(hold))),
  })
}

/** Whether a hold can still be signed or accepted at `now`. */
export function holdIsLive(
  hold: Pick<HoldRow, 'status' | 'expiresAt'>,
  now: number
): boolean {
  return (
    (hold.status === 'unsigned' || hold.status === 'held') &&
    now <= hold.expiresAt
  )
}

/**
 * The user's live hold, if any: there is at most one (`firstTips.hold`).
 * Only the newest holds of the day are read; a hold lives 10 minutes.
 */
export async function liveHoldOf(
  ctx: QueryCtx,
  userId: Id<'users'>,
  now: number
): Promise<HoldRow | null> {
  const recent = await ctx.db
    .query('firstTipHolds')
    .withIndex('by_user_created', (q) =>
      q.eq('userId', userId).gte('createdAt', now - HOLD_LIFE_MS)
    )
    .order('desc')
    .take(HOLDS_PER_DAY + 1)
  return recent.find((h) => holdIsLive(h, now)) ?? null
}

/**
 * Whether the user has a signed hold, still within its life, for the first
 * gift of this device key: the gift reserved now makes it ready
 * (`hold_ready`).
 */
export async function signedHoldOfGift(
  ctx: QueryCtx,
  gift: { userId: Id<'users'>; devicePublicKey: string; now: number }
): Promise<boolean> {
  const recent = await ctx.db
    .query('firstTipHolds')
    .withIndex('by_user_created', (q) =>
      q.eq('userId', gift.userId).gte('createdAt', gift.now - HOLD_LIFE_MS)
    )
    .take(HOLDS_PER_DAY + 1)
  return recent.some(
    (hold) =>
      hold.status === 'held' &&
      gift.now <= hold.expiresAt &&
      hold.devicePublicKey === gift.devicePublicKey.toLowerCase()
  )
}

/**
 * Fails the user's holds that are not accepted yet and wait on the first
 * gift for this device key: that gift was refused for good, so it can
 * never back them. A failed hold is never accepted. Runs in the mutation
 * that closes the gift, so no later run can accept the hold meanwhile.
 */
export async function failHoldsOfGift(
  ctx: MutationCtx,
  gift: {
    userId: Id<'users'>
    devicePublicKey: string
    failure: string
    now: number
  }
): Promise<void> {
  const recent = await ctx.db
    .query('firstTipHolds')
    .withIndex('by_user_created', (q) =>
      q.eq('userId', gift.userId).gte('createdAt', gift.now - HOLD_LIFE_MS)
    )
    .take(HOLDS_PER_DAY + 1)
  for (const hold of recent) {
    if (
      (hold.status === 'unsigned' || hold.status === 'held') &&
      hold.devicePublicKey === gift.devicePublicKey.toLowerCase()
    ) {
      await ctx.db.patch(hold._id, {
        status: 'failed',
        failure: gift.failure.slice(0, 100),
        updatedAt: gift.now,
      })
    }
  }
}
