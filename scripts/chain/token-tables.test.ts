/// <reference types="vite/client" />
/**
 * The per-token tables (`convex/schema/tokens.ts`, the `tabAccounts` index
 * `by_reader_contract`): registered, additive, and each lookup names one
 * contract. Rows written before them read as they did.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it } from 'vitest'
import schema from '../../convex/schema'
import { insertTabAccount } from '../../convex/lib/chain/tabLedger'

const modules = import.meta.glob('../../convex/**/*.ts')

const TAB_XLM = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const TAB_USDC = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const READER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'
const T0 = Date.UTC(2026, 11, 2, 12)

describe('per-token tables', () => {
  it('keeps one state row per balance contract, found by its contract', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      for (const tabContractId of [TAB_XLM, TAB_USDC]) {
        await ctx.db.insert('tabContractStates', {
          network: 'TESTNET',
          chainEpoch: 'testnet-tokens',
          tabContractId,
          refreshedAt: T0,
        })
      }
    })
    const found = await t.run((ctx) =>
      ctx.db
        .query('tabContractStates')
        .withIndex('by_contract', (q) =>
          q.eq('network', 'TESTNET').eq('tabContractId', TAB_USDC)
        )
        .collect()
    )
    expect(found.map((r) => r.tabContractId)).toEqual([TAB_USDC])
  })

  it('finds a reader’s account by contract, one per token, beside the older index', async () => {
    const t = convexTest(schema, modules)
    const ids = await t.run(async (ctx) => {
      const userId = await ctx.db.insert('users', {
        username: 'reader',
        createdAt: T0,
        updatedAt: T0,
      })
      const out: Record<string, string> = {}
      for (const tabContractId of [TAB_XLM, TAB_USDC]) {
        const row = await insertTabAccount(ctx, {
          network: 'TESTNET',
          chainEpoch: 'testnet-tokens',
          userId,
          readerAddress: READER,
          tabContractId,
          now: T0,
        })
        out[tabContractId] = row._id
      }
      return out
    })
    for (const tabContractId of [TAB_XLM, TAB_USDC]) {
      const rows = await t.run((ctx) =>
        ctx.db
          .query('tabAccounts')
          .withIndex('by_reader_contract', (q) =>
            q.eq('readerAddress', READER).eq('tabContractId', tabContractId)
          )
          .collect()
      )
      expect(rows.map((r) => r._id)).toEqual([ids[tabContractId]])
    }
    const byReader = await t.run((ctx) =>
      ctx.db
        .query('tabAccounts')
        .withIndex('by_reader', (q) => q.eq('readerAddress', READER))
        .collect()
    )
    expect(byReader).toHaveLength(2)
  })
})
