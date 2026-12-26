'use client'

/**
 * The live services of the writer's wallet withdrawal (`Tab.claim`):
 * Stellar testnet RPC for the contract's `claimable` and the claim's
 * return value, and Add money's own live services for everything the
 * wallet does (connect, approve exactly the envelope shown, send, poll).
 * Loaded with the Withdraw sheet (`import()`), never in a first load.
 *
 * `Tab.claim` has no Quilltip prepare: the contract pays the whole
 * claimable amount to `recipient` only, whoever sends it, and it stays
 * open under a pause (contracts/tab/src/contract.rs). As on the legacy
 * earnings page (`lib/tab-ui/tab-calls.ts`), the call is encoded with the
 * Tab bindings and the amount is read with the `claimable` view; as in Add
 * money, it is built and simulated with the writer's address as the source
 * before the wallet is asked, its fee is shown first, and the wallet's
 * signed envelope must have the same hash. It takes the writer's own money
 * out, so it goes on at any fee the wallet can pay.
 */
import type { ConvexReactClient } from 'convex/react'
import { rpc, scValToNative } from '@stellar/stellar-sdk'
import {
  asStep,
  assembleWithFee,
  createLiveServices,
  liveDeps,
  type LiveDeps,
} from '@/lib/addMoney/live/services'
import { StepError } from '@/lib/addMoney/services'
import { OPERATION_TTL_SECONDS } from '@/lib/tab-ui/operation-flow'
import {
  readClaimable,
  readClaimableSince,
  tabContractCall,
} from '@/lib/tab-ui/tab-calls'
import type { ClaimServices } from '../claim'

type SiteConfig = ReturnType<LiveDeps['config']>

/** The reads only a claim needs, beside `LiveDeps`. */
export type ClaimChain = {
  /** The contract's `claimable` for `owner`, in stroops. */
  claimable(owner: string, c: SiteConfig): Promise<string>
  /** The same from the ledger `since` on; null when it is not read. */
  claimableSince(
    owner: string,
    since: number,
    c: SiteConfig
  ): Promise<bigint | null>
  /** A confirmed transaction's return value, as the SDK reads it; null
   * when it has none. */
  returnValue(hash: string, c: SiteConfig): Promise<unknown>
}

/** Said when the site has no Tab contract configured. */
export const NOT_ON_THIS_SITE =
  'Withdrawing with your wallet is not available on this site yet.'

let server: rpc.Server | null = null
function rpcServer(c: SiteConfig): rpc.Server {
  server ??= new rpc.Server(c.rpcUrl, { allowHttp: c.allowHttp })
  return server
}

/** The real network. */
export function liveClaimChain(): ClaimChain {
  return {
    claimable: (owner, c) =>
      readClaimable(rpcServer(c), {
        tabContractId: c.tabContractId,
        networkPassphrase: c.passphrase,
        owner,
      }),
    claimableSince: (owner, since, c) =>
      readClaimableSince(rpcServer(c), {
        tabContractId: c.tabContractId,
        networkPassphrase: c.passphrase,
        owner,
        since,
      }),
    async returnValue(hash, c) {
      const tx = await rpcServer(c).getTransaction(hash)
      return tx.status === rpc.Api.GetTransactionStatus.SUCCESS &&
        tx.returnValue
        ? scValToNative(tx.returnValue)
        : null
    },
  }
}

/** What the contract returned as paid, in stroops: a non-negative i128
 * read as a bigint. Anything else is not a figure. */
export function paidFrom(value: unknown): string | null {
  return typeof value === 'bigint' && value >= BigInt(0)
    ? value.toString()
    : null
}

export function createLiveClaimServices(
  convex: ConvexReactClient,
  deps: LiveDeps = liveDeps(),
  chain: ClaimChain = liveClaimChain()
): ClaimServices {
  const wallet = createLiveServices(convex, deps)
  const config = (): SiteConfig => {
    try {
      return deps.config()
    } catch {
      throw new StepError({
        kind: 'refused',
        message: NOT_ON_THIS_SITE,
        retry: false,
      })
    }
  }
  return {
    wallets: wallet.wallets,
    connection: wallet.connection,
    connect: wallet.connect,
    disconnect: wallet.disconnect,
    warm: wallet.warm,
    approve: wallet.approve,
    submit: wallet.submit,
    poll: wallet.poll,
    drop: wallet.drop,
    now: wallet.now,
    async prepareClaim(address) {
      const c = config()
      try {
        const amount = await chain.claimable(address, c)
        if (BigInt(amount) <= BigInt(0)) return { amount: '0', prepared: null }
        const clock = await deps.clock(c)
        // The time bound follows the ledger, as the network checks it.
        const ledgerOffset = clock.closedAt - deps.now()
        const maxTime =
          Math.floor((deps.now() + ledgerOffset) / 1000) + OPERATION_TTL_SECONDS
        const built = await assembleWithFee(
          deps,
          tabContractCall({
            call: { method: 'claim' },
            source: address,
            tabContractId: c.tabContractId,
            networkPassphrase: c.passphrase,
            maxTime,
          }),
          c,
          'any'
        )
        return {
          amount,
          prepared: {
            requestId: crypto.randomUUID(),
            call: 'claim',
            contractId: c.tabContractId,
            // Nothing is deposited: the claim pays out.
            amount: '0',
            key: null,
            clock,
            fee: { stroops: built.fee, paidBy: 'wallet' },
            maxTime,
            ledgerOffset,
            payload: { kind: 'tx', xdr: built.xdr, hash: built.hash },
          },
        }
      } catch (error) {
        throw asStep(error, address)
      }
    },
    async paid(hash) {
      try {
        return paidFrom(await chain.returnValue(hash, config()))
      } catch {
        return null
      }
    },
    earningsNow: (address, sent) =>
      wallet.afterRequest(
        sent,
        (since, c) => chain.claimableSince(address, since, c),
        (left) => left > BigInt(0)
      ),
  }
}
