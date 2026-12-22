/**
 * Mints an eligible article's collectible with `Nft.mint_eligible`
 * (docs/architecture/v2/06-app-integration.md, section 6.3).
 *
 * The order of a mint: simulate, check again, sign, store the envelope,
 * authorize, check again, send. Nothing is written from the reply to the send.
 * A later run looks the transaction up by its hash, so a run that stops at any
 * point neither loses a stored envelope nor stores a second one while the first
 * can still land. Only a stored and authorized envelope is ever sent. A
 * signature that the store refused is dropped with the run.
 *
 * The check before the send is the last stop. An envelope that was sent can
 * still land until its time bound, `MINT_ENVELOPE_SECONDS` after it was signed.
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
import { FeeOverMaximum, assembleEnvelope } from '../../../lib/stellar/envelope'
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
  MINT_SEND_MARGIN_SECONDS,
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
  rpcClient: Pick<RpcClient, 'getLatestLedger' | 'getTransaction'>
  submitter: MintSubmitter
  work(): Promise<{ open: NftAutoMint | null; ready: NftAutoMint[] }>
  advance(
    jobId: NftAutoMint['_id'],
    change: NftAutoMintChange
  ): Promise<NftAutoMint | null>
  /** Whether the authorized envelope may still be sent, read again. */
  maySend(
    jobId: NftAutoMint['_id'],
    envelope: { txHash: string; ledgerCloseTime: number }
  ): Promise<boolean>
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
  const { keypair, passphrase, server, rpcClient, submitter } = deps
  const { work, advance, maySend } = deps
  const minter = keypair.publicKey()

  /**
   * The newest ledger and its close time, from one response. Null stops the
   * step: RPC did not answer, or did not name the close time.
   */
  async function latestLedger(): Promise<Ledger | null> {
    const latest = await rpcClient.getLatestLedger().catch(() => null)
    return latest?.closeTime
      ? { sequence: latest.sequence, closeTime: latest.closeTime }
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

  /** The hash (hex) of an envelope, from its own bytes. */
  function hashOf(envelope: { hash(): Uint8Array }): string {
    return Buffer.from(envelope.hash()).toString('hex')
  }

  /**
   * Sends the stored envelope, for the first time or again. The store answers
   * twice, each time with the clock of RPC as it is then: it authorizes the
   * envelope, and it says right before the send whether that still holds. It
   * compares the hash of these bytes with the stored one.
   */
  async function send(job: NftAutoMint): Promise<void> {
    const { envelopeXdr } = job
    if (!envelopeXdr) return
    const txHash = hashOf(TransactionBuilder.fromXDR(envelopeXdr, passphrase))
    const ledger = await latestLedger()
    if (!ledger) return
    const authorized = await advance(job._id, {
      kind: 'authorize',
      txHash,
      ledgerCloseTime: ledger.closeTime,
    })
    if (!authorized?.dispatched) return
    const last = await latestLedger()
    if (!last) return
    const envelope = { txHash, ledgerCloseTime: last.closeTime }
    if (!(await maySend(job._id, envelope))) return
    await submitter
      .send({ reference: txHash, txHash, envelopeXdr })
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
    } else if (proof.latestLedgerCloseTime === 0) {
      // RPC did not name the close time, so nothing is known about the bound.
      return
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

  /**
   * `next`: this job did not mint, and another may. `stop`: RPC did not answer
   * a question that every job asks, about the minter account or the ledger.
   */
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

    const account = await server.getAccount(minter).catch(() => null)
    if (!account) return 'stop'
    let call: Transaction
    let simulation: rpc.Api.SimulateTransactionResponse
    try {
      call = draft(account, job)
      simulation = await server.simulateTransaction(call)
    } catch {
      return step({ kind: 'retry', reason: 'simulation_unavailable' })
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
    // So little time that no envelope bound to this ledger could be sent.
    const late = () => maxTime - Date.now() / 1000 <= MINT_SEND_MARGIN_SECONDS
    // RPC is behind, for every job alike. A later run tries again.
    if (late()) return 'stop'
    let envelope: Transaction
    try {
      envelope = assembleEnvelope(
        TransactionBuilder.cloneFrom(call, {
          timebounds: { minTime: 0, maxTime },
        }).build(),
        simulation
      )
    } catch (error) {
      return step(
        error instanceof FeeOverMaximum
          ? { kind: 'hold', reason: 'fee_ceiling' }
          : { kind: 'retry', reason: 'simulation_unusable' }
      )
    }
    if (BigInt(envelope.fee) > MINT_ENVELOPE_CEILING) {
      return step({ kind: 'hold', reason: 'fee_ceiling' })
    }
    // The calls above take time. The store reads every condition of the envelope
    // again, and nothing waits between its answer and the signature.
    const before = await latestLedger()
    if (!before) return 'stop'
    const mayGoOn = await advance(job._id, {
      kind: 'validate',
      envelope: { maxTime, ledgerCloseTime: before.closeTime },
    })
    if (!mayGoOn) return 'next'
    if (late()) return 'stop'
    envelope.sign(keypair)
    const after = await latestLedger()
    if (!after) return 'stop'
    const saved = await advance(job._id, {
      kind: 'prepare',
      envelopeXdr: envelope.toXDR(),
      txHash: hashOf(envelope),
      firstPossibleLedger: ledger.sequence + 1,
      maxTime,
      ledgerCloseTime: after.closeTime,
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
