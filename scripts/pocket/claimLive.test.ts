import { Keypair, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk'
import type { ConvexReactClient } from 'convex/react'
import { describe, expect, it, vi } from 'vitest'

// The wallet kit reaches the browser's wallets; the tests stand in for it.
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))

import { FUNDS_READ_MS, type LiveDeps } from '@/lib/addMoney/live/services'
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import { StepError } from '@/lib/addMoney/services'
import {
  NOT_ON_THIS_SITE,
  createLiveClaimServices,
  paidFrom,
  type ClaimChain,
} from '@/lib/pocket/live/claim'

const PASSPHRASE = 'Test SDF Network ; September 2015'
const TAB = StrKey.encodeContract(Buffer.alloc(32, 7))
const WRITER = Keypair.random().publicKey()
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)

type Built = Parameters<LiveDeps['assemble']>[0]

function harness(
  o: {
    claimable?: string
    fee?: string
    /** What the wallet can spend, in stroops; null when it is not read;
     * `silent` when the read never answers. */
    spendable?: string | null | 'silent'
    /** The network has no account for the writer's address; or its answer
     * did not come. The SDK gives the same error for both. */
    account?: 'missing' | 'unread'
    config?: 'missing'
    returnValue?: unknown
    returnThrows?: boolean
  } = {}
) {
  const built: Built[] = []
  const deps = {
    config: () => {
      if (o.config === 'missing') throw new Error('no contract')
      return {
        passphrase: PASSPHRASE,
        tabContractId: TAB,
        rpcUrl: 'http://127.0.0.1:1',
      } as ReturnType<LiveDeps['config']>
    },
    clock: async () => ({ sequence: 1_000, closedAt: NOW - 2_000 }),
    assemble: vi.fn(async (call: Built) => {
      built.push(call)
      if (o.account) throw new Error(`Account not found: ${WRITER}`)
      return { xdr: 'UNSIGNED', hash: 'aa'.repeat(32), fee: o.fee ?? '105354' }
    }),
    walletFunds: async () =>
      o.spendable === 'silent'
        ? new Promise<null>(() => {})
        : o.account === 'missing'
          ? 'no-account'
          : o.spendable
            ? { spendable: o.spendable }
            : null,
    now: () => NOW,
  } as unknown as LiveDeps
  const chain: ClaimChain = {
    claimable: vi.fn(async () => o.claimable ?? '136500000'),
    returnValue: vi.fn(async () => {
      if (o.returnThrows) throw new Error('rpc down')
      return o.returnValue ?? null
    }),
  }
  const convex = {} as ConvexReactClient
  return {
    services: createLiveClaimServices(convex, deps, chain),
    deps,
    chain,
    built,
  }
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error instanceof StepError ? error.failure : String(error)
  }
  return 'no error'
}

describe('preparing a wallet withdrawal', () => {
  it('reads the contract and asks no wallet when nothing is there', async () => {
    const h = harness({ claimable: '0' })
    await expect(h.services.prepareClaim(WRITER)).resolves.toEqual({
      amount: '0',
      prepared: null,
    })
    expect(h.deps.assemble).not.toHaveBeenCalled()
  })

  it('builds Tab.claim to the writer, sent from the writer, with the amount the contract holds', async () => {
    const h = harness({ claimable: '136500000' })
    const { amount, prepared } = await h.services.prepareClaim(WRITER)
    expect(amount).toBe('136500000')
    expect(prepared).toMatchObject({
      call: 'claim',
      contractId: TAB,
      amount: '0',
      key: null,
      fee: { stroops: '105354', paidBy: 'wallet' },
      payload: { kind: 'tx', xdr: 'UNSIGNED', hash: 'aa'.repeat(32) },
    })
    const call = h.built[0]!
    expect(call.method).toBe('claim')
    expect(call.source).toBe(WRITER)
    expect(call.contractId).toBe(TAB)
    // The one argument, `recipient`, is the writer's own address.
    expect(call.args).toHaveLength(1)
    expect(scValToNative(call.args[0] as xdr.ScVal)).toBe(WRITER)
    // The time bound follows the ledger.
    expect(prepared!.maxTime).toBe(call.maxTime)
    expect(prepared!.ledgerOffset).toBe(-2_000)
  })

  it('goes on at any fee, and hands the review the whole fee', async () => {
    for (const fee of [
      (FEE_CEILING_STROOPS + BigInt(1)).toString(),
      '75162114',
      '1000000000',
    ]) {
      const h = harness({ fee })
      const { prepared } = await h.services.prepareClaim(WRITER)
      expect(prepared!.fee).toEqual({ stroops: fee, paidBy: 'wallet' })
    }
  })

  it('stops on a fee that cannot be read', async () => {
    for (const fee of ['', ' ', '1.5', '-1', '0x10', 'NaN', '1e7'])
      expect(
        await failure(harness({ fee }).services.prepareClaim(WRITER)),
        `"${fee}"`
      ).toEqual({ kind: 'fee-unread' })
  })

  it('stops when the wallet cannot pay the fee, and only then', async () => {
    const fee = '105354'
    expect(
      await failure(
        harness({ fee, spendable: '105353' }).services.prepareClaim(WRITER)
      )
    ).toEqual({ kind: 'fee-short', feeStroops: fee, spendable: '105353' })
    for (const spendable of [fee, null]) {
      const h = harness({ fee, spendable })
      const { prepared } = await h.services.prepareClaim(WRITER)
      expect(prepared!.fee.stroops).toBe(fee)
    }
  })

  it('goes on when what the wallet can spend is not read in time', async () => {
    vi.useFakeTimers()
    try {
      const h = harness({ spendable: 'silent' })
      const asked = h.services.prepareClaim(WRITER)
      await vi.advanceTimersByTimeAsync(FUNDS_READ_MS)
      expect((await asked).prepared!.fee.stroops).toBe('105354')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says a wallet the network does not have cannot pay the fee, never that the network was not reached', async () => {
    expect(
      await failure(
        harness({ account: 'missing' }).services.prepareClaim(WRITER)
      )
    ).toEqual({ kind: 'no-account' })
  })

  it('never says a wallet has no account when its read failed', async () => {
    expect(
      await failure(
        harness({ account: 'unread' }).services.prepareClaim(WRITER)
      )
    ).toMatchObject({ kind: 'refused', unreached: true })
  })

  it('says plainly when the site has no Tab contract', async () => {
    const h = harness({ config: 'missing' })
    expect(await failure(h.services.prepareClaim(WRITER))).toEqual({
      kind: 'refused',
      message: NOT_ON_THIS_SITE,
      retry: false,
    })
    expect(h.chain.claimable).not.toHaveBeenCalled()
  })
})

describe('what a confirmed claim paid', () => {
  it('takes the figure from the transaction return value', async () => {
    const h = harness({ returnValue: BigInt(136500000) })
    await expect(h.services.paid('aa')).resolves.toBe('136500000')
  })

  it('reads a zero return as nothing paid', async () => {
    const h = harness({ returnValue: BigInt(0) })
    await expect(h.services.paid('aa')).resolves.toBe('0')
  })

  it('never throws, and gives no figure it cannot read', async () => {
    await expect(
      harness({ returnThrows: true }).services.paid('aa')
    ).resolves.toBeNull()
    await expect(
      harness({ returnValue: null }).services.paid('aa')
    ).resolves.toBeNull()
    await expect(
      harness({ config: 'missing' }).services.paid('aa')
    ).resolves.toBeNull()
  })

  it('accepts only a non-negative integer', () => {
    expect(paidFrom(BigInt(5))).toBe('5')
    expect(paidFrom(BigInt(-1))).toBeNull()
    expect(paidFrom(5)).toBeNull()
    expect(paidFrom('5')).toBeNull()
  })
})
