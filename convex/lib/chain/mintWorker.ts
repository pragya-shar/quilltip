/**
 * Mints an eligible article's collectible with `Nft.mint_eligible`
 * (docs/architecture/v2/06-app-integration.md, section 6.3).
 *
 * The order of a mint: simulate, sign, store the envelope, authorize, send.
 * Nothing is written from the reply to the send. A later run looks the
 * transaction up by its hash, so a run that stops at any point neither loses
 * an envelope nor signs a second one while the first can still land.
 */
import {
  Account,
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  type Keypair,
  type Transaction,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import type {
  NftAutoMintChange,
  NftAutoMintHeldReason,
} from '../../schema/nftAutoMints'
import { hexToBytes } from './ids'
import {
  MINTER_FLOOR,
  MINT_ENVELOPE_CEILING,
  MINT_ENVELOPE_SECONDS,
  MINT_INCLUSION_FEE,
  type NftAutoMint,
} from './mintPolicy'
import type { GetTransactionResult, RpcClient } from './rpc'
import type { SettlementSubmitter } from './settler'

/**
 * Only the two calls of a settlement submitter that take a signed envelope or
 * read the key's own balance. Its other calls build `Tab.settle`, which the
 * minter key must never sign.
 */
export type MintSubmitter = Pick<SettlementSubmitter, 'send' | 'balance'>

type WorkerDeps = {
  keypair: Keypair
  passphrase: string
  server: Pick<rpc.Server, 'getAccount' | 'simulateTransaction'>
  rpcClient: Pick<RpcClient, 'getHealth' | 'getTransaction'>
  submitter: MintSubmitter
  work(): Promise<{ open: NftAutoMint | null; ready: NftAutoMint[] }>
  advance(
    jobId: NftAutoMint['_id'],
    change: NftAutoMintChange
  ): Promise<NftAutoMint | null>
}

export type MintWorker = {
  /** Resolves the stored envelope, or sends it again while it can land. */
  recover(): Promise<void>
  /**
   * Mints for the first ready job that the contract accepts. `sent`: its
   * envelope is stored. `waiting`: an earlier envelope is still open, or RPC
   * did not answer.
   */
  dispatch(): Promise<'sent' | 'waiting' | 'idle'>
}

type Ledger = { sequence: number; closeTime: number }

/** `PausableError::EnforcedPause` and `AccessControlError::Unauthorized`. */
const HOLD_OF_CODE: Readonly<Record<number, NftAutoMintHeldReason>> = {
  77: 'wrong_token',
  78: 'invalid_tab_total',
  1000: 'paused',
  2000: 'attester_missing',
}

/** What a refused simulation of `mint_eligible` means for the job. */
export function refusal(message: string): NftAutoMintChange {
  const code = Number(/Error\(Contract, #(\d+)\)/.exec(message)?.[1])
  if (code === 70 || code === 71) return { kind: 'refused', code }
  const reason = HOLD_OF_CODE[code]
  return reason
    ? { kind: 'hold', reason }
    : { kind: 'retry', reason: `simulation: ${message.slice(0, 200)}` }
}

/**
 * RPC holds every ledger the envelope could be in, the last of them closed
 * after its time bound, and none has it.
 */
function provesAbsence(job: NftAutoMint, proof: GetTransactionResult) {
  return (
    proof.status === 'NOT_FOUND' &&
    job.maxTime !== undefined &&
    job.firstPossibleLedger !== undefined &&
    proof.latestLedgerCloseTime > job.maxTime &&
    proof.latestLedger >= job.firstPossibleLedger &&
    proof.oldestLedger > 0 &&
    proof.oldestLedger <= job.firstPossibleLedger
  )
}

export function mintWorker(deps: WorkerDeps): MintWorker {
  const { keypair, passphrase, server, rpcClient, submitter, work, advance } =
    deps
  const minter = keypair.publicKey()

  async function latestLedger(): Promise<Ledger | null> {
    const health = await rpcClient.getHealth().catch(() => null)
    return health?.status === 'healthy' && health.latestLedgerCloseTime > 0
      ? {
          sequence: health.latestLedger,
          closeTime: health.latestLedgerCloseTime,
        }
      : null
  }

  /** The unsigned call. Its time bound is set when it is signed. */
  function draft(account: Account, job: NftAutoMint): Transaction {
    return new TransactionBuilder(account, {
      fee: MINT_INCLUSION_FEE,
      networkPassphrase: passphrase,
    })
      .addOperation(
        new Contract(job.nftContractId).call(
          'mint_eligible',
          Address.fromString(minter).toScVal(),
          nativeToScVal(hexToBytes(job.articleKey)),
          Address.fromString(job.token).toScVal(),
          nativeToScVal(BigInt(job.tabTotal), { type: 'i128' })
        )
      )
      .setTimebounds(0, 0)
      .build()
  }

  /** Sends the stored envelope, after the store authorized it. */
  async function send(job: NftAutoMint): Promise<void> {
    if (!job.envelopeXdr || !job.txHash) return
    const ledger = await latestLedger()
    if (!ledger) return
    const authorized = await advance(job._id, {
      kind: 'authorize',
      ledgerCloseTime: ledger.closeTime,
    })
    if (!authorized?.dispatched) return
    await submitter
      .send({
        reference: job.txHash,
        txHash: job.txHash,
        envelopeXdr: job.envelopeXdr,
      })
      .catch(() => undefined)
  }

  async function recover(): Promise<void> {
    const { open } = await work()
    if (!open?.txHash || open.maxTime === undefined) return
    const { txHash } = open
    const proof = await rpcClient
      .getTransaction(txHash, { allowIncompleteEvents: true })
      .catch(() => null)
    if (proof?.txHash !== txHash) return
    if (proof.status !== 'NOT_FOUND') {
      await advance(open._id, {
        kind: 'complete',
        txHash,
        outcome: proof.status === 'SUCCESS' ? 'success' : 'failed',
      })
    } else if (proof.latestLedgerCloseTime > open.maxTime) {
      await advance(open._id, {
        kind: 'expire',
        txHash,
        absenceProven: provesAbsence(open, proof),
      })
    } else {
      await send(open)
    }
  }

  /** `next`: this job did not mint; another may. `stop`: RPC did not answer. */
  async function tryMint(
    candidate: NftAutoMint
  ): Promise<'sent' | 'next' | 'stop'> {
    const job = await advance(candidate._id, { kind: 'validate' })
    if (!job) return 'next'
    const step = async (change: NftAutoMintChange) => {
      await advance(job._id, change)
      return 'next' as const
    }

    const balance = await submitter.balance()
    if (balance === null || balance < MINTER_FLOOR) {
      return step({
        kind: 'hold',
        reason: 'minter_low',
        balance: balance === null ? null : balance.toString(),
      })
    }

    let call: Transaction
    let simulation: rpc.Api.SimulateTransactionResponse
    try {
      call = draft(await server.getAccount(minter), job)
      simulation = await server.simulateTransaction(call)
    } catch {
      return 'stop'
    }
    if (rpc.Api.isSimulationError(simulation)) {
      return step(refusal(simulation.error))
    }
    if (rpc.Api.isSimulationRestore(simulation)) {
      return step({ kind: 'hold', reason: 'restore_required' })
    }

    const ledger = await latestLedger()
    if (!ledger) return 'stop'
    const maxTime = ledger.closeTime + MINT_ENVELOPE_SECONDS
    const envelope = rpc
      .assembleTransaction(
        TransactionBuilder.cloneFrom(call, {
          timebounds: { minTime: 0, maxTime },
        }).build(),
        simulation
      )
      .build()
    if (BigInt(envelope.fee) > MINT_ENVELOPE_CEILING) {
      return step({ kind: 'hold', reason: 'fee_ceiling' })
    }
    envelope.sign(keypair)
    const saved = await advance(job._id, {
      kind: 'prepare',
      envelopeXdr: envelope.toXDR(),
      txHash: Buffer.from(envelope.hash()).toString('hex'),
      firstPossibleLedger: ledger.sequence + 1,
      maxTime,
      tabTotalSent: job.tabTotal,
    })
    if (!saved) return 'next'
    await send(saved)
    return 'sent'
  }

  async function dispatch(): Promise<'sent' | 'waiting' | 'idle'> {
    const { open, ready } = await work()
    if (open) return 'waiting'
    for (const job of ready) {
      const outcome = await tryMint(job)
      if (outcome !== 'next') return outcome === 'sent' ? 'sent' : 'waiting'
    }
    return 'idle'
  }

  return { recover, dispatch }
}
