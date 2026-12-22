import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  rpc,
  scValToNative,
  type Keypair,
  type Transaction,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { FeeOverMaximum, assembleEnvelope } from '../../../lib/stellar/envelope'
import type { WithdrawalChange } from '../../schema/tabWithdrawals'
import { decodeContractEventXdr } from './events'
import type { GetTransactionResult, RpcClient } from './rpc'
import type { SettlementSubmitter } from './settler'
import { BALANCE_ALERT_STROOPS } from './settler'
import {
  CLAIM_ENVELOPE_CEILING,
  CLAIM_ENVELOPE_SECONDS,
  CLAIM_INCLUSION_FEE,
  withdrawalEnabled,
  type Withdrawal,
} from './withdrawalPolicy'

type Latest = { sequence: number; closeTime: number; healthy?: boolean }
type Credit = { amount: string; ledger: number }

export type WithdrawalRun = {
  recover(latest: Latest): Promise<boolean>
  dispatch(latest: Latest, balance: bigint | null): Promise<boolean>
}

type WorkerDeps = {
  keypair: Keypair
  passphrase: string
  server: Pick<rpc.Server, 'getAccount' | 'simulateTransaction'>
  rpcClient: Pick<RpcClient, 'getHealth' | 'getTransaction'>
  submitter: Pick<SettlementSubmitter, 'balance' | 'send'>
  work(): Promise<{
    open: Withdrawal | null
    queued: Withdrawal | null
  }>
  advance(
    jobId: Withdrawal['_id'],
    change: WithdrawalChange
  ): Promise<Withdrawal | null>
  /** Told the envelope of an open withdrawal found in a ledger. */
  included?(envelopeXdr: string | undefined): void
}

const ZERO = BigInt(0)

function funded(balance: bigint | null): boolean {
  return (
    balance !== null &&
    balance >= BALANCE_ALERT_STROOPS + CLAIM_ENVELOPE_CEILING
  )
}

function successfulOutcome(
  proof: GetTransactionResult,
  job: Withdrawal
): 'paid' | 'empty' | 'unconfirmed' {
  if (proof.contractEventsIncomplete) return 'unconfirmed'
  let paid = false
  for (const encoded of proof.contractEventsXdr.flat()) {
    try {
      const event = decodeContractEventXdr(encoded)
      const amount = (event.data as { amount?: unknown } | null)?.amount
      if (
        event.contractId === job.tabContractId &&
        event.name === 'claimed' &&
        event.topics[1] === job.address &&
        typeof amount === 'bigint' &&
        amount > ZERO
      )
        paid = true
    } catch {
      return 'unconfirmed'
    }
  }
  return paid ? 'paid' : 'empty'
}

export function withdrawalWorker(deps: WorkerDeps): WithdrawalRun {
  const { keypair, passphrase, server, rpcClient, submitter, work, advance } =
    deps

  async function freshLedger(previous: Latest): Promise<Latest | null> {
    const health = await rpcClient.getHealth().catch(() => null)
    if (
      health?.status !== 'healthy' ||
      health.latestLedger < previous.sequence ||
      health.latestLedgerCloseTime <= 0 ||
      health.latestLedgerCloseTime < previous.closeTime
    )
      return null
    return {
      sequence: health.latestLedger,
      closeTime: health.latestLedgerCloseTime,
    }
  }

  function build(
    account: Account,
    job: Withdrawal,
    method: 'claimable' | 'claim' | 'config',
    fee: string,
    maxTime: number
  ) {
    const args =
      method === 'config' ? [] : [Address.fromString(job.address).toScVal()]
    return new TransactionBuilder(account, {
      fee,
      networkPassphrase: passphrase,
    })
      .addOperation(new Contract(job.tabContractId).call(method, ...args))
      .setTimebounds(0, maxTime)
      .build()
  }

  async function credit(
    job: Withdrawal,
    latest: Latest
  ): Promise<Credit | 'restore_required' | null> {
    try {
      // The view uses a dummy sequence. It cannot consume the source's slot.
      const tx = build(
        new Account(keypair.publicKey(), '0'),
        job,
        'claimable',
        BASE_FEE,
        latest.closeTime + CLAIM_ENVELOPE_SECONDS
      )
      const sim = await server.simulateTransaction(tx)
      if (rpc.Api.isSimulationRestore(sim)) return 'restore_required'
      if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) return null
      const amount = scValToNative(sim.result.retval)
      if (
        typeof amount !== 'bigint' ||
        amount < ZERO ||
        sim.latestLedger < latest.sequence
      ) {
        return null
      }
      return { amount: amount.toString(), ledger: sim.latestLedger }
    } catch {
      return null
    }
  }

  async function tabConfigMatches(job: Withdrawal, latest: Latest) {
    try {
      const tx = build(
        new Account(keypair.publicKey(), '0'),
        job,
        'config',
        BASE_FEE,
        latest.closeTime + CLAIM_ENVELOPE_SECONDS
      )
      const sim = await server.simulateTransaction(tx)
      if (
        !rpc.Api.isSimulationSuccess(sim) ||
        rpc.Api.isSimulationRestore(sim) ||
        !sim.result ||
        sim.latestLedger < latest.sequence
      )
        return false
      const config = scValToNative(sim.result.retval) as {
        token?: unknown
        treasury?: unknown
      } | null
      return (
        config?.token === job.token &&
        typeof config.treasury === 'string' &&
        config.treasury !== job.address
      )
    } catch {
      return false
    }
  }

  function provesAbsence(job: Withdrawal, proof: GetTransactionResult) {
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

  async function expire(job: Withdrawal, proof?: GetTransactionResult) {
    const released = await advance(job._id, {
      kind: 'expire',
      absenceProven: proof !== undefined && provesAbsence(job, proof),
    })
    return !released
  }

  async function send(
    job: Withdrawal,
    latest: Latest,
    proof?: GetTransactionResult
  ) {
    if (!job.envelopeXdr || !job.txHash || !job.maxTime || !withdrawalEnabled())
      return true
    if (!funded(await submitter.balance().catch(() => null))) return true
    const current = await freshLedger(latest)
    if (!current) return true
    if (current.closeTime > job.maxTime) return expire(job, proof)
    const authorized = await advance(job._id, {
      kind: 'authorize',
      ledgerCloseTime: current.closeTime,
    })
    if (!authorized?.dispatched || !withdrawalEnabled()) return true
    // The network rejects a broadcast that arrives after expiry without a fee.
    // The allowance unit remains used.
    await submitter
      .send({
        reference: job.txHash,
        txHash: job.txHash,
        envelopeXdr: job.envelopeXdr,
      })
      .catch(() => undefined)
    return true
  }

  async function recoverOpen(
    job: Withdrawal,
    latest: Latest
  ): Promise<boolean> {
    if (!job.txHash || job.maxTime === undefined) return true
    const found = await rpcClient
      .getTransaction(job.txHash, { allowIncompleteEvents: true })
      .catch(() => null)
    const proof = found?.txHash === job.txHash ? found : undefined
    if (proof && proof.status !== 'NOT_FOUND' && proof.ledger !== null) {
      deps.included?.(job.envelopeXdr)
      const released = await advance(job._id, {
        kind: 'complete',
        outcome:
          proof.status === 'FAILED' ? 'failed' : successfulOutcome(proof, job),
      })
      return !released
    }
    const transactionHead = proof?.latestLedgerCloseTime ?? 0
    if (
      (latest.healthy && latest.closeTime > job.maxTime) ||
      transactionHead > job.maxTime
    ) {
      return expire(job, proof)
    }
    if (!withdrawalEnabled() && !job.dispatched) {
      return !(await advance(job._id, {
        kind: 'stop',
        reason: 'withdrawal_off',
      }))
    }
    if (proof?.status !== 'NOT_FOUND') return true

    // The transaction lookup can be newer than the cycle's first health read.
    return send(
      job,
      {
        sequence: Math.max(latest.sequence, proof.latestLedger),
        closeTime: Math.max(latest.closeTime, transactionHead),
      },
      proof
    )
  }

  async function prepare(job: Withdrawal) {
    try {
      const account = await server.getAccount(keypair.publicKey())
      const draft = build(account, job, 'claim', CLAIM_INCLUSION_FEE, 0)
      const simulation = await server.simulateTransaction(draft)
      if (!rpc.Api.isSimulationSuccess(simulation))
        return 'simulation_unavailable'
      if (rpc.Api.isSimulationRestore(simulation)) return 'restore_required'
      return { draft, simulation }
    } catch {
      return 'simulation_unavailable'
    }
  }

  return {
    async recover(latest) {
      const { open, queued } = await work()
      if (open && (await recoverOpen(open, latest))) return true
      if (queued && !withdrawalEnabled()) {
        await advance(queued._id, { kind: 'stop', reason: 'withdrawal_off' })
      }
      return false
    },

    async dispatch(latest, balance) {
      if (!withdrawalEnabled()) return false
      const { open, queued } = await work()
      if (open || !queued) return !!open
      const job = await advance(queued._id, { kind: 'validate' })
      if (!job) return false
      const available = await credit(job, latest)
      if (!available || typeof available === 'string') {
        await advance(job._id, {
          kind: 'stop',
          reason: available ?? 'credit_unavailable',
        })
        return false
      }
      if (BigInt(available.amount) === ZERO) {
        await advance(job._id, { kind: 'empty', ledger: available.ledger })
        return false
      }
      if (!funded(balance)) {
        await advance(job._id, { kind: 'stop', reason: 'source_balance' })
        return false
      }
      if (latest.closeTime <= 0) {
        await advance(job._id, {
          kind: 'stop',
          reason: 'ledger_clock_unavailable',
        })
        return false
      }
      if (!(await tabConfigMatches(job, latest))) {
        await advance(job._id, { kind: 'stop', reason: 'tab_config_changed' })
        return false
      }
      const draft = await prepare(job)
      if (typeof draft === 'string') {
        await advance(job._id, { kind: 'stop', reason: draft })
        return false
      }
      if (!(await advance(job._id, { kind: 'validate' }))) return false
      const signing = await freshLedger(latest)
      if (!signing) {
        await advance(job._id, {
          kind: 'stop',
          reason: 'ledger_clock_unavailable',
        })
        return false
      }
      const maxTime = signing.closeTime + CLAIM_ENVELOPE_SECONDS
      let prepared: Transaction
      try {
        const bounded = TransactionBuilder.cloneFrom(draft.draft, {
          timebounds: { minTime: 0, maxTime },
        }).build()
        prepared = assembleEnvelope(bounded, draft.simulation)
      } catch (error) {
        await advance(job._id, {
          kind: 'stop',
          reason:
            error instanceof FeeOverMaximum
              ? 'fee_ceiling'
              : 'simulation_unavailable',
        })
        return false
      }
      if (BigInt(prepared.fee) > CLAIM_ENVELOPE_CEILING) {
        await advance(job._id, { kind: 'stop', reason: 'fee_ceiling' })
        return false
      }
      prepared.sign(keypair)
      const saved = await advance(job._id, {
        kind: 'prepare',
        envelopeXdr: prepared.toXDR(),
        txHash: Buffer.from(prepared.hash()).toString('hex'),
        firstPossibleLedger: signing.sequence + 1,
        maxTime,
        amount: available.amount,
      })
      if (!saved?.sequenceOpen) return false
      return send(saved, signing)
    },
  }
}
