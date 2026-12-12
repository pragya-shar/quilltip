import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
  type Keypair,
  type Transaction,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import type { WithdrawalChange } from '../../schema/tabWithdrawals'
import { decodeContractEventXdr } from './events'
import { toStoredValue } from './indexerStore'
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

type Latest = { sequence: number; closeTime: number }
type Credit = { amount: string; ledger: number }
type Observation = NonNullable<Withdrawal['observation']>

export type WithdrawalRun = {
  recover(latest: Latest): Promise<boolean>
  dispatch(latest: Latest, balance: bigint | null): Promise<boolean>
  reconcileReleased(latest: Latest): Promise<void>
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
    checking: Withdrawal[]
    feeChecks: Withdrawal[]
  }>
  advance(
    jobId: Withdrawal['_id'],
    change: WithdrawalChange
  ): Promise<Withdrawal | null>
}

const ZERO = BigInt(0)

function funded(balance: bigint | null): boolean {
  return (
    balance !== null &&
    balance >= BALANCE_ALERT_STROOPS + CLAIM_ENVELOPE_CEILING
  )
}

function actualFee(result: string | null): string | undefined {
  if (!result) return undefined
  try {
    const charged = xdr.TransactionResult.fromXDR(
      result,
      'base64'
    ).feeCharged.toString()
    return BigInt(charged) >= ZERO ? charged : undefined
  } catch {
    return undefined
  }
}

function claimed(events: string[][], job: Withdrawal): string | undefined {
  for (const event of events.flat()) {
    try {
      const decoded = decodeContractEventXdr(event)
      if (
        decoded.contractId !== job.tabContractId ||
        decoded.name !== 'claimed'
      )
        continue
      const topics = toStoredValue(decoded.topics) as unknown[]
      const data = toStoredValue(decoded.data) as Record<string, unknown>
      const amount = BigInt(String(data.amount))
      if (topics[1] === job.address && amount > ZERO) return amount.toString()
    } catch {
      // The indexed event can still supply the proof for this transaction.
    }
  }
  return undefined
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

  async function reconcile(job: Withdrawal, latest: Latest) {
    let current: Credit | null = null
    if (job.observation?.kind === 'failed' && job.chargedFee !== undefined) {
      const observed = await credit(job, latest)
      if (
        observed &&
        typeof observed !== 'string' &&
        observed.ledger >= job.observation.ledger
      )
        current = observed
    }
    await advance(job._id, {
      kind: 'reconcile',
      ...(current ? { credit: current.amount } : {}),
    })
  }

  async function send(job: Withdrawal, latest: Latest) {
    if (!job.envelopeXdr || !job.txHash || !withdrawalEnabled()) return
    if (!funded(await submitter.balance().catch(() => null))) return
    const current = await freshLedger(latest)
    if (!current) return
    const authorized = await advance(job._id, {
      kind: 'authorize',
      ledgerCloseTime: current.closeTime,
    })
    if (!authorized?.dispatched || !withdrawalEnabled()) return
    // A timeout and every ambiguous response leave this envelope in the slot.
    await submitter
      .send({
        reference: job.txHash,
        txHash: job.txHash,
        envelopeXdr: job.envelopeXdr,
      })
      .catch(() => undefined)
  }

  function provesNoCharge(job: Withdrawal, proof: GetTransactionResult) {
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

  async function lookup(job: Withdrawal) {
    if (!job.txHash) return null
    const proof = await rpcClient.getTransaction(job.txHash).catch(() => null)
    return proof?.txHash === job.txHash ? proof : null
  }

  async function observe(
    job: Withdrawal,
    proof: GetTransactionResult,
    latest: Latest
  ) {
    if (proof.status === 'NOT_FOUND' || proof.ledger === null) return false
    const amount =
      proof.status === 'SUCCESS'
        ? claimed(proof.contractEventsXdr, job)
        : undefined
    const fee = actualFee(proof.resultXdr)
    const updated = await advance(job._id, {
      kind: 'observe',
      observation: {
        kind: proof.status === 'FAILED' ? 'failed' : amount ? 'paid' : 'zero',
        ledger: proof.ledger,
        ...(amount ? { amount } : {}),
      },
      ...(fee === undefined ? {} : { chargedFee: fee }),
    })
    if (!updated) return false
    await reconcile(updated, latest)
    return true
  }

  async function recheckFee(job: Withdrawal) {
    const proof = await lookup(job)
    const fee =
      proof && proof.status !== 'NOT_FOUND'
        ? actualFee(proof.resultXdr)
        : undefined
    await advance(job._id, {
      kind: 'recheck_fee',
      ...(fee === undefined ? {} : { chargedFee: fee }),
      feeKnownZero: proof !== null && provesNoCharge(job, proof),
      windowClosed:
        proof?.status === 'NOT_FOUND' &&
        job.maxTime !== undefined &&
        proof.oldestLedgerCloseTime > job.maxTime,
    })
  }

  async function recoverOpen(
    job: Withdrawal,
    latest: Latest
  ): Promise<boolean> {
    if (job.maxTime === undefined) return true
    const proof = await lookup(job)
    if (proof && proof.status !== 'NOT_FOUND' && proof.ledger !== null) {
      return !(await observe(job, proof, latest))
    }
    const current = await freshLedger(latest)
    if (
      (current?.closeTime ?? 0) > job.maxTime ||
      (proof?.latestLedgerCloseTime ?? 0) > job.maxTime
    ) {
      const updated = await advance(job._id, {
        kind: 'expire',
        feeKnownZero: proof !== null && provesNoCharge(job, proof),
      })
      return !updated || updated.sequenceOpen === true
    }
    if (
      proof?.status === 'NOT_FOUND' &&
      current &&
      withdrawalEnabled() &&
      (await tabConfigMatches(job, current))
    ) {
      await send(job, current)
    }
    return true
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
      const { open } = await work()
      return open ? recoverOpen(open, latest) : false
    },

    async reconcileReleased(latest) {
      const { queued, checking, feeChecks } = await work()
      if (queued && !withdrawalEnabled()) {
        await advance(queued._id, { kind: 'hold', reason: 'withdrawal_off' })
      }
      for (const job of checking) await reconcile(job, latest)
      for (const job of feeChecks) await recheckFee(job)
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
          kind: 'hold',
          reason: available ?? 'credit_unavailable',
        })
        return false
      }
      if (BigInt(available.amount) === ZERO) {
        const observed = await advance(job._id, {
          kind: 'observe',
          observation: { kind: 'zero', ledger: available.ledger },
        })
        if (observed) await reconcile(observed, latest)
        return false
      }
      if (!funded(balance)) {
        await advance(job._id, { kind: 'hold', reason: 'source_balance' })
        return false
      }
      if (latest.closeTime <= 0) {
        await advance(job._id, {
          kind: 'hold',
          reason: 'ledger_clock_unavailable',
        })
        return false
      }
      if (!(await tabConfigMatches(job, latest))) {
        await advance(job._id, { kind: 'hold', reason: 'tab_config_changed' })
        return false
      }
      const draft = await prepare(job)
      if (typeof draft === 'string') {
        await advance(job._id, { kind: 'hold', reason: draft })
        return false
      }
      if (!(await advance(job._id, { kind: 'validate' }))) return false
      const signing = await freshLedger(latest)
      if (!signing) {
        await advance(job._id, {
          kind: 'hold',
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
        prepared = rpc.assembleTransaction(bounded, draft.simulation).build()
      } catch {
        await advance(job._id, {
          kind: 'hold',
          reason: 'simulation_unavailable',
        })
        return false
      }
      if (BigInt(prepared.fee) > CLAIM_ENVELOPE_CEILING) {
        await advance(job._id, { kind: 'hold', reason: 'fee_ceiling' })
        return false
      }
      prepared.sign(keypair)
      const saved = await advance(job._id, {
        kind: 'prepare',
        envelopeXdr: prepared.toXDR(),
        txHash: Buffer.from(prepared.hash()).toString('hex'),
        firstPossibleLedger: signing.sequence + 1,
        maxTime,
        maximumFee: prepared.fee,
        amount: available.amount,
      })
      if (!saved?.sequenceOpen) return false
      await send(saved, signing)
      return true
    },
  }
}
