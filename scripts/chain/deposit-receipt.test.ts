/**
 * The reader's own deposit by its transaction (`balance.depositReceipt`):
 * what the Add money sheet finishes on. Only a deposit the index applied,
 * into this Tab, from the reader's own verified wallet, answers; a change
 * of the balance by anything else never does.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import {
  EPOCH,
  PASSPHRASE,
  READER,
  XLM,
  as,
  ev,
  ingest,
  modules,
  seed,
  withTabEnv,
} from './tab-kit'
import { seedAddress } from './fixtures'

withTabEnv()

const HASH = 'c1'.repeat(32)
const OTHER_READER = seedAddress(52)

async function otherReader(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const now = Date.now()
    return ctx.db.insert('users', {
      username: 'other-reader',
      email: 'other-reader@example.test',
      stellarAddress: OTHER_READER,
      stellarAddressVerifiedAt: now,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: now,
      updatedAt: now,
    })
  })
}

async function patchEvent(
  t: ReturnType<typeof convexTest>,
  patch: Record<string, unknown>
) {
  await t.run(async (ctx) => {
    const rows = (await ctx.db.query('chainEvents').collect()).filter(
      (row) => row.txHash === HASH
    )
    for (const row of rows) await ctx.db.patch(row._id, patch)
  })
}

describe('a deposit by its transaction', () => {
  it('answers the reader’s own applied deposit with its wallet and amount', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const reader = as(t, s.readerId)
    expect(
      await reader.query(api.balance.depositReceipt, { txHash: HASH })
    ).toBeNull()
    await ingest(
      t,
      ev.deposited(READER, BigInt(10) * XLM, BigInt(20) * XLM, {
        txHash: HASH,
      })
    )
    expect(
      await reader.query(api.balance.depositReceipt, { txHash: HASH })
    ).toEqual({
      txHash: HASH,
      address: READER,
      amount: (BigInt(10) * XLM).toString(),
    })
  })

  it('never answers another reader’s deposit, even in the same transaction', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const otherId = await otherReader(t)
    await ingest(
      t,
      ev.deposited(OTHER_READER, BigInt(10) * XLM, BigInt(10) * XLM, {
        txHash: HASH,
      })
    )
    expect(
      await as(t, s.readerId).query(api.balance.depositReceipt, {
        txHash: HASH,
      })
    ).toBeNull()
    // The other reader sees their own.
    expect(
      await as(t, otherId).query(api.balance.depositReceipt, { txHash: HASH })
    ).toMatchObject({ address: OTHER_READER })
  })

  it('waits while the index has not applied it', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    await ingest(
      t,
      ev.deposited(READER, BigInt(10) * XLM, BigInt(20) * XLM, {
        txHash: HASH,
      })
    )
    await patchEvent(t, { handled: 'pending' })
    expect(
      await as(t, s.readerId).query(api.balance.depositReceipt, {
        txHash: HASH,
      })
    ).toBeNull()
  })

  it('never answers a deposit into another contract or another epoch', async () => {
    for (const patch of [
      { contractId: 'C'.padEnd(56, 'B') },
      { chainEpoch: `${EPOCH}-before` },
    ]) {
      const t = convexTest(schema, modules)
      const s = await seed(t)
      await ingest(
        t,
        ev.deposited(READER, BigInt(10) * XLM, BigInt(20) * XLM, {
          txHash: HASH,
        })
      )
      await patchEvent(t, patch)
      expect(
        await as(t, s.readerId).query(api.balance.depositReceipt, {
          txHash: HASH,
        })
      ).toBeNull()
    }
  })

  it('answers nothing while signed out', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await ingest(
      t,
      ev.deposited(READER, BigInt(10) * XLM, BigInt(20) * XLM, {
        txHash: HASH,
      })
    )
    expect(
      await t.query(api.balance.depositReceipt, { txHash: HASH })
    ).toBeNull()
  })
})
