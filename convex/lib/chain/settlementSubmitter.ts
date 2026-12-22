/**
 * `SettlementSubmitter` implementations (docs/architecture/v2/05-flows-and-admin.md,
 * section 5.7, item 4).
 *
 * `localKeySubmitter` signs `Tab.settle` with the settler key and sends it
 * through RPC. A hosted relayer implements the same interface: it simulates
 * through RPC, `prepare` returns its own job reference, and `send` and
 * `lookup` call the relayer. The caller runs the network guard and reads the
 * secret; this module never reads the environment.
 */
import {
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  rpc,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { FeeOverMaximum, assembleEnvelope } from '../../../lib/stellar/envelope'
import type { RpcClient } from './rpc'
import {
  CycleWait,
  EXTRA_POLL_MS,
  EXTRA_SETTLE_MS,
  FeeCeiling,
  extraRequest,
  settleArgs,
  settledContract,
  type LookupOutcome,
  type PreparedSubmission,
  type RunState,
  type SendOutcome,
  type SettleVoucher,
  type SettlementSubmitter,
  type SimulationOutcome,
} from './settler'

/** Inclusion fee per settlement transaction, on top of the resource fee. */
export const SETTLE_INCLUSION_FEE = '10000'

function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}

type SettleServer = Pick<
  rpc.Server,
  | 'getAccount'
  | 'getAccountEntry'
  | 'simulateTransaction'
  | 'prepareTransaction'
  | 'sendTransaction'
>
type SettleClient = Pick<RpcClient, 'getHealth' | 'getTransaction'>

/**
 * `server` and `rpcClient` for a cycle beside `TAB_CONTRACT_ID`: each method
 * here is one RPC request, and each goes through `extraRequest`.
 *
 * An envelope that the run saw included has used its sequence, whichever run
 * sent it, so an account read below it comes from a node that has not caught
 * up. Such a node would also refuse the next sequence, so the cycle signs
 * nothing and leaves its pairs to the next run. This is for the envelopes of
 * these cycles only: one of `TAB_CONTRACT_ID` takes the sequence it reads.
 */
export function extraRpc(args: {
  server: SettleServer
  rpcClient: SettleClient
  run: RunState
  now: () => number
}): { server: SettleServer; rpcClient: SettleClient } {
  const { server, rpcClient, run } = args
  const request = extraRequest(run, args.now)
  return {
    server: {
      getAccount: async (address) => {
        const account = await request('getAccount', EXTRA_SETTLE_MS, () =>
          server.getAccount(address)
        )
        const { included } = run
        const sequence = account.sequenceNumber()
        if (included !== null && BigInt(sequence) < included) {
          throw new CycleWait('The account read is behind', {
            sequence,
            included: included.toString(),
          })
        }
        return account
      },
      getAccountEntry: (address) =>
        request('getAccountEntry', EXTRA_SETTLE_MS, () =>
          server.getAccountEntry(address)
        ),
      simulateTransaction: (tx) =>
        request('simulateTransaction', EXTRA_SETTLE_MS, () =>
          server.simulateTransaction(tx)
        ),
      // The SDK makes one request here: a second simulation.
      prepareTransaction: (tx) =>
        request('prepareTransaction', EXTRA_SETTLE_MS, () =>
          server.prepareTransaction(tx)
        ),
      sendTransaction: (tx) =>
        request('sendTransaction', EXTRA_SETTLE_MS, () =>
          server.sendTransaction(tx)
        ),
    },
    rpcClient: {
      getHealth: () =>
        request('getHealth', EXTRA_POLL_MS, () => rpcClient.getHealth()),
      getTransaction: (hash, options) =>
        request('getTransaction', EXTRA_POLL_MS, () =>
          rpcClient.getTransaction(hash, options)
        ),
    },
  }
}

export function localKeySubmitter(args: {
  /** Raw ed25519 seed or a `Keypair` of the settler account. */
  keypair: Keypair
  passphrase: string
  tabContractId: string
  server: SettleServer
  /** Used for `getTransaction`, which returns the contract events. */
  rpcClient: Pick<RpcClient, 'getTransaction'>
}): SettlementSubmitter {
  const { keypair, passphrase, tabContractId, server, rpcClient } = args
  const settler = keypair.publicKey()
  const contract = new Contract(tabContractId)

  async function build(vouchers: SettleVoucher[], maxTime: number) {
    const account = await server.getAccount(settler)
    return new TransactionBuilder(account, {
      fee: String(Math.max(Number(BASE_FEE), Number(SETTLE_INCLUSION_FEE))),
      networkPassphrase: passphrase,
    })
      .addOperation(contract.call('settle', ...settleArgs(settler, vouchers)))
      .setTimebounds(0, maxTime)
      .build()
  }

  return {
    kind: 'localKey',
    settlerAddress: settler,

    async simulate(vouchers): Promise<SimulationOutcome> {
      let tx
      try {
        tx = await build(vouchers, Math.floor(Date.now() / 1000) + 300)
      } catch (error) {
        if (error instanceof CycleWait) throw error
        return { ok: false, kind: 'transient', message: message(error) }
      }
      try {
        const sim = await server.simulateTransaction(tx)
        if (rpc.Api.isSimulationError(sim)) {
          return {
            ok: false,
            kind: 'contract',
            message: sim.error.slice(0, 500),
          }
        }
        // The fee of the envelope `prepare` would build from this answer.
        return { ok: true, fee: BigInt(assembleEnvelope(tx, sim).fee) }
      } catch (error) {
        if (error instanceof CycleWait) throw error
        // The network answered. The run compares this fee with its limits, as
        // any other: it takes a dear batch apart, and holds a dear pair alone.
        if (error instanceof FeeOverMaximum) {
          return { ok: true, fee: error.fee }
        }
        return { ok: false, kind: 'transient', message: message(error) }
      }
    },

    async prepare(vouchers, maxTime, maxFee): Promise<PreparedSubmission> {
      const prepared = await server.prepareTransaction(
        await build(vouchers, maxTime)
      )
      // The key signs nothing here but one `settle` on this contract. Withdraw
      // signs its own transactions and never comes through this function.
      if (settledContract(prepared.toXDR()) !== tabContractId) {
        throw new Error('Not a settlement on this balance contract')
      }
      const fee = BigInt(prepared.fee)
      if (fee > maxFee) throw new FeeCeiling(fee)
      prepared.sign(keypair)
      const txHash = Buffer.from(prepared.hash()).toString('hex')
      return {
        reference: txHash,
        txHash,
        envelopeXdr: prepared.toXDR(),
      }
    },

    async send(prepared): Promise<SendOutcome> {
      if (!prepared.envelopeXdr) {
        return { status: 'rejected', message: 'No signed envelope' }
      }
      try {
        const tx = TransactionBuilder.fromXDR(prepared.envelopeXdr, passphrase)
        const r = await server.sendTransaction(tx)
        if (r.status === 'PENDING' || r.status === 'DUPLICATE') {
          return { status: 'sent' }
        }
        if (r.status === 'TRY_AGAIN_LATER') {
          return { status: 'transient', message: 'TRY_AGAIN_LATER' }
        }
        return {
          status: 'rejected',
          message:
            `ERROR ${r.errorResult ? r.errorResult.toXDR('base64') : ''}`.trim(),
        }
      } catch (error) {
        if (error instanceof CycleWait) throw error
        return { status: 'transient', message: message(error) }
      }
    },

    async lookup(prepared): Promise<LookupOutcome> {
      const hash = prepared.txHash ?? prepared.reference
      const r = await rpcClient.getTransaction(hash)
      if (r.status === 'NOT_FOUND') return { status: 'not_found' }
      if (r.status === 'FAILED') {
        return { status: 'failed', txHash: r.txHash, ledger: r.ledger }
      }
      return {
        status: 'success',
        txHash: r.txHash,
        ledger: r.ledger ?? 0,
        contractEventsXdr: r.contractEventsXdr,
      }
    },

    async balance(): Promise<bigint | null> {
      try {
        const entry = await server.getAccountEntry(settler)
        return BigInt(entry.balance.toString())
      } catch {
        return null
      }
    },
  }
}
