import { Keypair, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk'
import type { ConvexReactClient } from 'convex/react'
import { describe, expect, it, vi } from 'vitest'

// The wallet kit reaches the browser's wallets; the tests stand in for it.
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))

import type { LiveDeps } from '@/lib/addMoney/live/services'
import { FUNDS_READ_MS } from '@/lib/tab-ui/walletFunds'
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
    /** What the network answers to the signed request. */
    send?: { status: string; latestLedger?: number }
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
    wallet: {
      getConnection: () => ({ address: WRITER, walletId: 'w' }),
      signTransaction: async () => ({ signedTxXdr: 'SIGNED' }),
    },
    parse: () => ({ hash: 'aa'.repeat(32), source: WRITER }),
    send: async () => o.send ?? { status: 'PENDING', hash: 'aa'.repeat(32) },
    wait: async () => {},
    lookUp: async () => {
      throw new TypeError('Failed to fetch')
    },
  } as unknown as LiveDeps
  const chain: ClaimChain = {
    claimable: vi.fn(async () => o.claimable ?? '136500000'),
    claimableSince: vi.fn(async () => null),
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

describe('what became of the earnings, after a claim with no payment seen', () => {
  const HASH = 'aa'.repeat(32)
  const AT = 2_000
  const sent = { hash: HASH, maxTime: NOW / 1000 + 300 }
  const HELD = BigInt(136_500_000)

  /** A node whose newest ledger is `node.ledger`; the contract holds
   * nothing for the writer from the ledger `node.paidAt` on, and this very
   * claim is what paid when `node.own` says so. */
  function network(
    node: { ledger: number; paidAt?: number; own?: boolean },
    o: Parameters<typeof harness>[0] = {}
  ) {
    const h = harness(o)
    const paid = () => node.ledger >= (node.paidAt ?? Infinity)
    h.deps.clock = async () => ({ sequence: node.ledger, closedAt: NOW })
    h.deps.lookUp = async () => ({
      ran: !!node.own && paid(),
      paid: !!node.own && paid(),
      ledger: node.ledger,
      closedAt: NOW,
    })
    h.chain.claimableSince = async (owner, since) =>
      owner !== WRITER || node.ledger < since ? null : paid() ? BigInt(0) : HELD
    return h
  }
  /** Sends a claim the network does not take. */
  async function refused(h: ReturnType<typeof harness>) {
    const { prepared } = await h.services.prepareClaim(WRITER)
    const signed = await h.services.approve(prepared!, WRITER)
    expect(await failure(h.services.submit(signed, prepared!))).toEqual({
      kind: 'failed',
    })
    return { hash: HASH, maxTime: prepared!.maxTime }
  }

  it('refused as it was sent: nothing left once another tab was paid, and an amount only by a ledger after the one the refusal names', async () => {
    for (const latestLedger of [AT, undefined])
      for (const [paidAt, at, after] of [
        [Infinity, null, HELD],
        [AT + 1, null, BigInt(0)],
        [AT, BigInt(0), BigInt(0)],
      ] as const) {
        const node = { ledger: AT, paidAt }
        const h = network(node, { send: { status: 'ERROR', latestLedger } })
        const claim = await refused(h)
        expect(await h.services.earningsNow(WRITER, claim)).toBe(at)
        node.ledger++
        expect(await h.services.earningsNow(WRITER, claim)).toBe(after)
      }
  })

  it('the same claim as another tab’s: refused here, and it paid', async () => {
    const node = { ledger: AT, paidAt: AT + 1, own: true }
    const h = network(node, { send: { status: 'ERROR', latestLedger: AT } })
    const claim = await refused(h)
    expect(await h.services.earningsNow(WRITER, claim)).toBeNull()
    node.ledger++
    expect(await h.services.earningsNow(WRITER, claim)).toBe('paid')
  })

  it('it lands between the two reads: it paid, not another request', async () => {
    const h = network({ ledger: AT, paidAt: AT })
    const looked = (paid: boolean) => ({
      ran: paid,
      paid,
      ledger: paid ? AT : AT - 1,
      closedAt: NOW,
    })
    const answers = [looked(false), looked(true)]
    h.deps.lookUp = async () => answers.shift()!
    expect(await h.services.earningsNow(WRITER, sent)).toBe('paid')
  })

  it('timed out here: an amount only once the claim can no longer land', async () => {
    const h = network({ ledger: AT })
    for (const [ran, closedAt, left] of [
      [false, NaN, null],
      [false, sent.maxTime * 1000, null],
      [false, sent.maxTime * 1000 + 1_000, HELD],
      [true, NOW, HELD],
    ] as const) {
      h.deps.lookUp = async () => ({ ran, paid: false, ledger: AT, closedAt })
      expect(
        await h.services.earningsNow(WRITER, sent),
        `${ran} ${closedAt}`
      ).toBe(left)
    }
  })

  it('never sent: what the contract holds now', async () => {
    const node = { ledger: AT, paidAt: AT + 1 }
    const h = network(node)
    expect(await h.services.earningsNow(WRITER)).toBe(HELD)
    node.ledger++
    expect(await h.services.earningsNow(WRITER)).toBe(BigInt(0))
  })

  it('a read with no answer is never "nothing left", and never an error', async () => {
    const h = network({ ledger: AT, paidAt: AT })
    h.chain.claimableSince = async () => null
    expect(await h.services.earningsNow(WRITER, sent)).toBeNull()
    expect(await h.services.earningsNow(WRITER)).toBeNull()
    const down = async () => {
      throw new TypeError('Failed to fetch')
    }
    h.chain.claimableSince = down
    expect(await h.services.earningsNow(WRITER, sent)).toBeNull()
    const node = network({ ledger: AT, paidAt: AT })
    node.deps.lookUp = down
    expect(await node.services.earningsNow(WRITER, sent)).toBeNull()
    expect(
      await harness({ config: 'missing' }).services.earningsNow(WRITER)
    ).toBeNull()
  })
})
