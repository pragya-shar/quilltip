/**
 * Transaction lifecycle helpers (docs/architecture/v2/06-app-integration.md,
 * section 6.1): build, simulate, sign, send and poll. Each step returns a
 * typed outcome; RPC and the wallet are injected, so tests run offline.
 *
 * The client never decides confirmation. Polling only drives the UI; Convex
 * verifies the transaction and the indexer confirms it.
 */
import {
  BASE_FEE,
  Contract,
  TransactionBuilder,
  rpc,
  type Transaction,
  type xdr,
} from '@stellar/stellar-sdk'
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import { bytesToHex } from '../bytes'
import { FeeOverMaximum, assembleEnvelope } from '../envelope'
import { isWalletError, type WalletError } from './wallet-errors'
import {
  describeContractFailure,
  raisingContract,
  type KnownContracts,
  type V2ErrorInfo,
} from './errors'

export type RpcLike = Pick<
  rpc.Server,
  'getAccount' | 'simulateTransaction' | 'sendTransaction' | 'getTransaction'
>

export type ContractCall = {
  contractId: string
  method: string
  args: xdr.ScVal[]
  /** The signer's address; also the transaction source. */
  source: string
  /** Upper time bound, unix seconds. */
  maxTime: number
  networkPassphrase: string
}

export type TxDeps = {
  server: RpcLike
  /** Signs an envelope; throws a `WalletError` on refusal or timeout. */
  sign: (xdr: string) => Promise<string>
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Called as each step starts, for progress copy. */
  onStep?: (step: TxStep) => void
  /**
   * Whether the source can pay this fee beside what the call itself takes.
   * A no stops the assembled call before the wallet is asked: the
   * simulation leaves the fee out, so the network would take the fee and
   * then fail the call.
   */
  affords?: (feeStroops: bigint) => Promise<boolean>
  /** A refusal here stops the assembled call before the wallet is asked. */
  beforeSign?: (simulationLedger: number) => Promise<void>
  /**
   * Awaited after signing and before anything is sent, with the envelope's
   * hash. A throw stops the call here: nothing leaves.
   */
  beforeSend?: (hash: string) => Promise<void>
  /**
   * This deployment's contract IDs. A simulation error code is decoded only
   * when the contract that raised it is one of them (token codes overlap
   * Core codes); otherwise the failure is generic.
   */
  contracts?: KnownContracts
  /**
   * `any`: the call goes on at any fee. Only for calls that take money out
   * or end a wait (lib/tab-ui/liveSend.ts); every other call stops above
   * `FEE_CEILING_STROOPS`.
   */
  feeLimit?: 'ceiling' | 'any'
}

export type TxStep = 'simulating' | 'signing' | 'sending'

export type TxOutcome =
  | { status: 'simulation_failed'; error: V2ErrorInfo; detail: string }
  /**
   * The assembled fee is above `FEE_CEILING_STROOPS`: stopped before the
   * wallet is asked. Nothing was signed or sent.
   */
  | { status: 'fee_too_high'; feeStroops: string }
  | { status: 'wallet_failed'; error: WalletError }
  | { status: 'send_error'; error: V2ErrorInfo; detail: string }
  /** `sendTransaction` accepted it; the hash is recorded next. */
  | { status: 'sent'; hash: string }
  /** Every resend got TRY_AGAIN_LATER until the time bound. */
  | { status: 'not_sent'; detail: string }

export const RESEND_DELAY_MS = 2_000
export const MAX_RESENDS = 5
export const POLL_INTERVAL_MS = 2_000
/** The client polls until `maxTime + 30 s` at the latest. */
export const POLL_GRACE_SECONDS = 30

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The assembled fee in stroops, or null when it is not a whole number of
 * stroops: such a fee is never read as one under the ceiling.
 */
export function readFee(fee: unknown): bigint | null {
  return typeof fee === 'string' && /^\d+$/.test(fee) ? BigInt(fee) : null
}

/** Builds the invocation with fee `BASE_FEE` and time bounds `[0, maxTime]`. */
export async function buildCall(
  server: RpcLike,
  call: ContractCall
): Promise<Transaction> {
  const account = await server.getAccount(call.source)
  return new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: call.networkPassphrase,
    timebounds: { minTime: 0, maxTime: call.maxTime },
  })
    .addOperation(new Contract(call.contractId).call(call.method, ...call.args))
    .build()
}

/**
 * Build, simulate, sign and send. Stops at the first failure; a simulation
 * failure is decoded to a contract error and nothing is submitted. A fee
 * above the ceiling, or one the source cannot pay (`affords`), stops before
 * `beforeSign` and the wallet.
 */
export async function sendContractCall(
  deps: TxDeps,
  call: ContractCall
): Promise<TxOutcome> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? defaultSleep

  let prepared: Transaction
  let simulationLedger: number
  deps.onStep?.('simulating')
  try {
    const tx = await buildCall(deps.server, call)
    const simulation = await deps.server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(simulation)) {
      const detail = simulation.error
      return {
        status: 'simulation_failed',
        error: describeContractFailure(detail, {
          raisedBy: raisingContract(simulation.events ?? []),
          contracts: deps.contracts ?? {},
        }),
        detail,
      }
    }
    prepared = assembleEnvelope(tx, simulation)
    simulationLedger = simulation.latestLedger
  } catch (error) {
    // Over every limit, `any` too: the wallet could not sign it.
    if (error instanceof FeeOverMaximum) {
      return { status: 'fee_too_high', feeStroops: error.fee.toString() }
    }
    const detail = message(error)
    return {
      status: 'simulation_failed',
      error: describeContractFailure(detail),
      detail,
    }
  }

  // The whole fee the wallet would show, resources included, before the
  // wallet is asked.
  const fee = readFee(prepared.fee)
  if (fee === null) {
    const detail = `Unreadable fee: ${String(prepared.fee)}`
    return {
      status: 'simulation_failed',
      error: describeContractFailure(detail),
      detail,
    }
  }
  if (deps.feeLimit !== 'any' && fee > FEE_CEILING_STROOPS) {
    return { status: 'fee_too_high', feeStroops: fee.toString() }
  }
  if (deps.affords && !(await deps.affords(fee))) {
    const detail = 'Insufficient balance for the call and its fee'
    return {
      status: 'simulation_failed',
      error: describeContractFailure(detail),
      detail,
    }
  }

  if (deps.beforeSign) await deps.beforeSign(simulationLedger)
  let signedXdr: string
  deps.onStep?.('signing')
  try {
    signedXdr = await deps.sign(prepared.toXDR())
  } catch (error) {
    if (isWalletError(error)) return { status: 'wallet_failed', error }
    throw error
  }

  const signed = TransactionBuilder.fromXDR(
    signedXdr,
    call.networkPassphrase
  ) as Transaction
  const hash = bytesToHex(signed.hash())
  await deps.beforeSend?.(hash)
  deps.onStep?.('sending')

  for (let attempt = 0; ; attempt++) {
    let result: rpc.Api.SendTransactionResponse
    try {
      result = await deps.server.sendTransaction(signed)
    } catch {
      // The envelope may have reached the network; report it as sent so the
      // hash is recorded and verification decides.
      return { status: 'sent', hash }
    }
    if (result.status === 'PENDING' || result.status === 'DUPLICATE') {
      return { status: 'sent', hash: result.hash || hash }
    }
    if (result.status === 'ERROR') {
      const resultName = result.errorResult?.result.type ?? 'ERROR'
      return {
        status: 'send_error',
        error: describeContractFailure(resultName),
        detail: resultName,
      }
    }
    // TRY_AGAIN_LATER: resend the same envelope, never after maxTime.
    if (
      attempt >= MAX_RESENDS ||
      now() + RESEND_DELAY_MS > call.maxTime * 1000
    ) {
      return { status: 'not_sent', detail: 'TRY_AGAIN_LATER' }
    }
    await sleep(RESEND_DELAY_MS)
  }
}

export type PollResult = 'SUCCESS' | 'FAILED' | 'TIMEOUT'

/** UI-only polling of `getTransaction` until a result or `maxTime + 30 s`. */
export async function pollTransaction(
  deps: Pick<TxDeps, 'server' | 'now' | 'sleep'>,
  hash: string,
  maxTime: number,
  signal?: AbortSignal
): Promise<PollResult> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? defaultSleep
  const deadline = (maxTime + POLL_GRACE_SECONDS) * 1000
  while (now() <= deadline && !signal?.aborted) {
    try {
      const res = await deps.server.getTransaction(hash)
      if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) return 'SUCCESS'
      if (res.status === rpc.Api.GetTransactionStatus.FAILED) return 'FAILED'
    } catch {
      // Transient RPC errors: keep polling until the deadline.
    }
    await sleep(POLL_INTERVAL_MS)
  }
  return 'TIMEOUT'
}
