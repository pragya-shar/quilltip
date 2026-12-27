/**
 * Parameterized action-layer helpers for backup passkey fee estimation,
 * signed rule submission, and daily 90-day rent-ahead renewal.
 *
 * Pure TypeScript (no `'use node'`) so tests can exercise the exact estimation,
 * simulation-before-claim, and moving-clock daily renewal orchestration without
 * network access, while `convex/passkeyBackup.ts` wires it to live testnet RPC
 * and the sponsor keypair.
 */
import { Buffer } from 'buffer'
import {
  BASE_FEE,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import {
  BACKUP_ADD_MAX_FEE_STROOPS,
  BACKUP_RECOVERY_MAX_FEE_STROOPS,
  BACKUP_SIGNED_FEE_MARGIN_DEN,
  BACKUP_SIGNED_FEE_MARGIN_NUM,
  bufferedSignedBackupFee,
  buildBackupHostFunction,
  estimateBackupFeeFromUnsigned,
  type BackupInvocationSpec,
} from './backupSponsor'
import {
  BACKUP_RENT_DAILY_BATCH,
  BACKUP_RENT_EXTEND_TO_LEDGERS,
  BACKUP_RENT_MAX_FEE_STROOPS,
  backupRentKeys,
  estimateBackupRentFromUnsignedRemoval,
  needsBackupRentRenewal,
  payBackupRent,
  readRentLives,
  type BackupRentServer,
  type PayBackupRentResult,
  type RentLivesReading,
} from './backupRent'
import type { KnownSigner, RulesReading } from './rules'

/**
 * Stand-in max-size key bytes (65-byte uncompressed P-256 generator point +
 * 191-byte credential id = 256 bytes) and 20-byte label for pre-passkey
 * unsigned add simulation.
 */
const STANDIN_P256_HEX =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'
const STANDIN_SIGNER_KEY_HEX = STANDIN_P256_HEX + 'aa'.repeat(191)
const STANDIN_LABEL = 'Backup passkey label'

export type BackupActionServer = BackupRentServer & {
  getLatestLedger(): Promise<{ sequence: number }>
}

export type BackupActionDeps = {
  rpcUrl?: string
  server?: BackupActionServer
  passphrase: string
  sponsor: Keypair
  pollMs?: number
  confirmTimeoutMs?: number
}

function resolveActionServer(deps: BackupActionDeps): BackupActionServer {
  if (deps.server) return deps.server
  if (!deps.rpcUrl) {
    throw new Error('Backup action requires either server or rpcUrl')
  }
  return new rpc.Server(deps.rpcUrl, {
    allowHttp: deps.rpcUrl.startsWith('http://'),
  }) as unknown as BackupActionServer
}

function readFeeChargedFromResult(
  got: { resultXdr?: unknown },
  fallback: bigint
): bigint {
  try {
    const xdrVal = got.resultXdr
    if (!xdrVal) return fallback
    const parsed =
      typeof xdrVal === 'string'
        ? xdr.TransactionResult.fromXDR(xdrVal, 'base64')
        : (xdrVal as { feeCharged?: unknown })
    const raw = (parsed as { feeCharged?: unknown }).feeCharged
    const str = String(
      typeof raw === 'function' ? (raw as () => unknown)() : raw
    )
    if (/^\d+$/.test(str) && BigInt(str) > BigInt(0)) return BigInt(str)
  } catch {
    // Fall back to submitted max fee so pool accounting never under-counts.
  }
  return fallback
}

/** Simulates an unsigned backup rule call to extract its baseline total fee. */
export async function simulateUnsignedBackupCall(
  deps: BackupActionDeps,
  spec: BackupInvocationSpec
): Promise<
  | { ok: true; totalFeeStroops: bigint }
  | { ok: false; code: string; detail: string }
> {
  const server = resolveActionServer(deps)
  const source = await server.getAccount(deps.sponsor.publicKey())
  const op = Operation.invokeHostFunction({
    func: buildBackupHostFunction(spec),
    auth: [],
  })
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: deps.passphrase,
  })
    .addOperation(op)
    .setTimeout(60)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim) || !('transactionData' in sim)) {
    return {
      ok: false,
      code: 'BACKUP_SIM_FAILED',
      detail: 'error' in sim ? String(sim.error) : 'unsigned simulation failed',
    }
  }
  const simData = sim.transactionData.build()
  const totalFeeStroops = BigInt(BASE_FEE) + BigInt(simData.resourceFee)
  return { ok: true, totalFeeStroops }
}

/**
 * Estimates all three pre-passkey fees before a backup passkey is created:
 * - add: unsigned add with max-size stand-in key (256 B) and 20 B label × 2;
 * - removal: unsigned `remove_context_rule(0)` × 3;
 * - 90-day rent: unsigned `remove_context_rule(0)` × 17.
 */
export async function estimateBackupAddFees(
  deps: BackupActionDeps,
  input: {
    account: string
    verifierContractId: string
    removalProbeRuleId?: number
  }
): Promise<
  | {
      ok: true
      estimatedAddFeeStroops: string
      estimatedRentFeeStroops: string
      estimatedRemovalFeeStroops: string
      unsignedAddStroops: string
      unsignedRemoveStroops: string
    }
  | { ok: false; code: string; detail: string }
> {
  const [remSim, addSim] = await Promise.all([
    simulateUnsignedBackupCall(deps, {
      kind: 'backup_remove',
      account: input.account,
      targetRuleId: input.removalProbeRuleId ?? 0,
    }),
    simulateUnsignedBackupCall(deps, {
      kind: 'backup_add',
      account: input.account,
      verifierContractId: input.verifierContractId,
      name: STANDIN_LABEL,
      signerKeyHex: STANDIN_SIGNER_KEY_HEX,
    }),
  ])
  if (!remSim.ok) return remSim
  if (!addSim.ok) return addSim

  const estimatedAdd = estimateBackupFeeFromUnsigned(
    'backup_add',
    addSim.totalFeeStroops
  )
  const estimatedRemoval = estimateBackupFeeFromUnsigned(
    'backup_remove',
    remSim.totalFeeStroops
  )
  const estimatedRent = estimateBackupRentFromUnsignedRemoval(
    remSim.totalFeeStroops
  )
  return {
    ok: true,
    estimatedAddFeeStroops: estimatedAdd.toString(),
    estimatedRentFeeStroops: estimatedRent.toString(),
    estimatedRemovalFeeStroops: estimatedRemoval.toString(),
    unsignedAddStroops: addSim.totalFeeStroops.toString(),
    unsignedRemoveStroops: remSim.totalFeeStroops.toString(),
  }
}

/** Estimates a removal or end-date fee via unsigned simulation × 3. */
export async function estimateBackupRemovalFee(
  deps: BackupActionDeps,
  input:
    | { kind: 'backup_remove'; account: string; targetRuleId: number }
    | {
        kind: 'backup_expire'
        account: string
        targetRuleId: number
        targetValidUntil: number
      }
): Promise<
  | { ok: true; estimatedFeeStroops: string; unsignedFeeStroops: string }
  | { ok: false; code: string; detail: string }
> {
  const sim = await simulateUnsignedBackupCall(deps, input)
  if (!sim.ok) return sim
  const estimated = estimateBackupFeeFromUnsigned(
    input.kind,
    sim.totalFeeStroops
  )
  return {
    ok: true,
    estimatedFeeStroops: estimated.toString(),
    unsignedFeeStroops: sim.totalFeeStroops.toString(),
  }
}

export type SubmitSignedBackupResult =
  | {
      ok: true
      txHash: string
      ledger: number
      feeStroops: string
      maxFeeStroops: string
    }
  | {
      ok: false
      stage: 'simulate' | 'cap' | 'claim' | 'send' | 'pending' | 'failed'
      code: string
      detail?: string
      txHash?: string
      estimatedFeeStroops?: string
      feeStroops: string
    }

/**
 * Simulates a passkey-signed backup or recovery call with the real signature,
 * enforces its fee ceiling and ×1.5 resource-fee margin BEFORE calling
 * `onBeforeSend` (which runs `claimBackup*Submit`), and then signs and sends
 * the single-operation transaction.
 */
export async function submitSignedBackupCall(
  deps: BackupActionDeps,
  input: {
    spec: BackupInvocationSpec
    signedEntryB64: string
    maxTime: number
    onBeforeSend?: (prepared: {
      txHash: string
      maxFeeStroops: string
      simFeeStroops: string
    }) => Promise<void>
  }
): Promise<SubmitSignedBackupResult> {
  const server = resolveActionServer(deps)
  const cap =
    input.spec.kind === 'backup_add'
      ? BACKUP_ADD_MAX_FEE_STROOPS
      : BACKUP_RECOVERY_MAX_FEE_STROOPS
  const signedEntry = xdr.SorobanAuthorizationEntry.fromXDR(
    input.signedEntryB64,
    'base64'
  )
  const op = Operation.invokeHostFunction({
    func: buildBackupHostFunction(input.spec),
    auth: [signedEntry],
  })

  // Step 1: Simulate with the real passkey signature before claiming submit.
  const simSource = await server.getAccount(deps.sponsor.publicKey())
  const simTx = new TransactionBuilder(simSource, {
    fee: BASE_FEE,
    networkPassphrase: deps.passphrase,
  })
    .addOperation(op)
    .setTimeout(0)
    .build()
  const sim = await server.simulateTransaction(simTx)
  if (rpc.Api.isSimulationError(sim) || !('transactionData' in sim)) {
    return {
      ok: false,
      stage: 'simulate',
      code: 'BACKUP_SIM_FAILED',
      detail: 'error' in sim ? String(sim.error) : 'signed simulation failed',
      feeStroops: '0',
    }
  }

  const simData = sim.transactionData.build()
  const simResourceFee = BigInt(simData.resourceFee)
  const inclusionFee = BigInt(BASE_FEE)
  const totalSimFee = inclusionFee + simResourceFee

  // Step 2: Check cap BEFORE calling `onBeforeSend` / `claimBackup*Submit` so
  // a fee-cap refusal leaves guard, signers, and intake untouched.
  try {
    bufferedSignedBackupFee(input.spec.kind, totalSimFee)
  } catch {
    return {
      ok: false,
      stage: 'cap',
      code: 'BACKUP_FEE_OVER_CAP',
      detail: `Signed simulation fee ${totalSimFee} exceeds cap ${cap}`,
      estimatedFeeStroops: totalSimFee.toString(),
      feeStroops: '0',
    }
  }

  const maxResourceFee = cap > inclusionFee ? cap - inclusionFee : BigInt(0)
  const desiredResourceFee =
    (simResourceFee * BACKUP_SIGNED_FEE_MARGIN_NUM +
      BACKUP_SIGNED_FEE_MARGIN_DEN -
      BigInt(1)) /
    BACKUP_SIGNED_FEE_MARGIN_DEN
  const bufferedResourceFee =
    desiredResourceFee > maxResourceFee ? maxResourceFee : desiredResourceFee
  const bufferedData = new SorobanDataBuilder(simData)
    .setResourceFee(bufferedResourceFee)
    .build()

  const freshSource = await server.getAccount(deps.sponsor.publicKey())
  const finalTx = new TransactionBuilder(freshSource, {
    fee: BASE_FEE,
    networkPassphrase: deps.passphrase,
    timebounds: { minTime: 0, maxTime: input.maxTime },
  })
    .addOperation(op)
    .setSorobanData(bufferedData)
    .build()
  finalTx.sign(deps.sponsor)

  const submittedMaxFee = BigInt(finalTx.fee)
  const txHash = Buffer.from(finalTx.hash()).toString('hex')

  // Step 3: Commit the claim mutation only after signed simulation fits cap.
  if (input.onBeforeSend) {
    try {
      await input.onBeforeSend({
        txHash,
        maxFeeStroops: submittedMaxFee.toString(),
        simFeeStroops: totalSimFee.toString(),
      })
    } catch (err) {
      const code =
        typeof (err as { data?: { code?: unknown } })?.data?.code === 'string'
          ? String((err as { data: { code: string } }).data.code)
          : 'BACKUP_CLAIM_FAILED'
      return {
        ok: false,
        stage: 'claim',
        code,
        detail: err instanceof Error ? err.message : String(err),
        txHash,
        feeStroops: '0',
      }
    }
  }

  // Step 4: Send transaction; handle ERROR and TRY_AGAIN_LATER immediately.
  const sent = await server.sendTransaction(finalTx)
  if (sent.status === 'ERROR') {
    return {
      ok: false,
      stage: 'send',
      code: 'BACKUP_SEND_ERROR',
      detail: sent.errorResult ? String(sent.errorResult) : 'send rejected',
      txHash,
      feeStroops: '0',
    }
  }
  if (sent.status === 'TRY_AGAIN_LATER') {
    return {
      ok: false,
      stage: 'send',
      code: 'BACKUP_TRY_AGAIN_LATER',
      detail: 'RPC returned TRY_AGAIN_LATER; transaction was not accepted',
      txHash,
      feeStroops: '0',
    }
  }
  if (sent.status !== 'PENDING' && sent.status !== 'DUPLICATE') {
    return {
      ok: false,
      stage: 'send',
      code: 'BACKUP_SEND_REJECTED',
      detail: `Unexpected sendTransaction status: ${String(sent.status)}`,
      txHash,
      feeStroops: '0',
    }
  }

  // Step 5: Poll until confirmed or timeout.
  const pollMs = deps.pollMs ?? 1_000
  const deadline = Date.now() + (deps.confirmTimeoutMs ?? 45_000)
  while (true) {
    const got = await server.getTransaction(txHash)
    if (got.status === 'SUCCESS') {
      const fee = readFeeChargedFromResult(got, submittedMaxFee)
      return {
        ok: true,
        txHash,
        ledger: got.ledger,
        feeStroops: fee.toString(),
        maxFeeStroops: submittedMaxFee.toString(),
      }
    }
    if (got.status === 'FAILED') {
      const fee = readFeeChargedFromResult(got, submittedMaxFee)
      return {
        ok: false,
        stage: 'failed',
        code: 'BACKUP_TX_FAILED',
        txHash,
        feeStroops: fee.toString(),
      }
    }
    if (Date.now() >= deadline) {
      return {
        ok: false,
        stage: 'pending',
        code: 'BACKUP_TX_PENDING',
        txHash,
        feeStroops: '0',
      }
    }
    await new Promise((r) => setTimeout(r, pollMs))
  }
}

export type DailyRentDueItem<UserId> = {
  userId: UserId
  account: string
}

export type DailyRentAccountContext = {
  account: string
  wasmHash: string
  knownSigners: readonly KnownSigner[]
}

export type DailyRentRenewalSummary = {
  currentLedger: number
  checked: number
  paid: number
  alreadyPaid: number
  skippedInProgress: number
  poolExhausted: boolean
  failed: number
}

function errorCodeOf(err: unknown): string | null {
  const data = (err as { data?: unknown } | null)?.data
  if (data && typeof data === 'object' && 'code' in data) {
    return String((data as { code: unknown }).code)
  }
  return null
}

/**
 * Daily 90-day rent-ahead renewal runner invoked from the daily snapshot job
 * only when at least one living-backup rent row exists:
 * 1. Learns `currentLedger` from the network first.
 * 2. Fetches a bounded batch of accounts due (< 45 days left or retry-ready).
 * 3. For each account sequentially:
 *    - Reads rules on chain and computes server-side `backupRentKeys` (5 keys
 *      for 2 active signers);
 *    - Re-reads every entry's `liveUntilLedgerSeq` right before paying: if all
 *      entries already have >= 45 days left (e.g. a lost-answer payment landed),
 *      records the verified dates with zero second payment;
 *    - Claims the per-account single-flight lock and add-pool budget;
 *    - Extends rent to 90 days ahead (`payBackupRent`) and records the outcome.
 */
export async function runDailyBackupRentRenewal<UserId>(deps: {
  now: number
  limit?: number
  verifierContractId: string
  getLatestLedger: () => Promise<number>
  listDue: (args: {
    currentLedger: number
    now: number
    limit: number
  }) => Promise<readonly DailyRentDueItem<UserId>[]>
  getAccountContext: (userId: UserId) => Promise<DailyRentAccountContext | null>
  readAccountRules: (account: string) => Promise<RulesReading>
  readLives: (keys: readonly string[]) => Promise<RentLivesReading>
  claim: (args: { userId: UserId; now: number }) => Promise<unknown>
  pay: (args: {
    keys: readonly string[]
    extendTo: number
    maxFeeStroops: bigint
  }) => Promise<PayBackupRentResult>
  recordResult: (args: {
    userId: UserId
    ok: boolean
    minLiveUntilLedger?: number
    verifiedAtLedger?: number
    coveredEntries?: number
    actualFeeStroops?: string
    estimatedFeeStroops?: string
    txHash?: string
    error?: string
    now: number
  }) => Promise<unknown>
}): Promise<DailyRentRenewalSummary> {
  const currentLedger = await deps.getLatestLedger()
  const due = await deps.listDue({
    currentLedger,
    now: deps.now,
    limit: deps.limit ?? BACKUP_RENT_DAILY_BATCH,
  })
  const summary: DailyRentRenewalSummary = {
    currentLedger,
    checked: due.length,
    paid: 0,
    alreadyPaid: 0,
    skippedInProgress: 0,
    poolExhausted: false,
    failed: 0,
  }
  if (due.length === 0) return summary

  for (const item of due) {
    const ctx = await deps.getAccountContext(item.userId)
    if (!ctx || ctx.knownSigners.length < 2) continue

    const reading = await deps.readAccountRules(ctx.account)
    const keysRes = backupRentKeys({
      account: ctx.account,
      reading,
      expectedWasmHash: ctx.wasmHash,
      verifierContractId: deps.verifierContractId,
      knownSigners: ctx.knownSigners,
    })
    const expectedEntries = 1 + 2 * ctx.knownSigners.length
    if (!keysRes.ok || keysRes.keys.length < expectedEntries) {
      await deps.recordResult({
        userId: item.userId,
        ok: false,
        error: keysRes.ok ? 'RENT_INCOMPLETE_KEYS' : `RENT_${keysRes.reason}`,
        now: deps.now,
      })
      summary.failed += 1
      continue
    }

    // Read all entry end dates right before paying. If an earlier lost-answer
    // payment already landed (or rent is >= 45 days ahead), record the real
    // dates without sending a second transaction.
    const lives = await deps.readLives(keysRes.keys)
    const allLive =
      lives.entries.length === keysRes.keys.length &&
      lives.minLiveUntilLedger !== null &&
      lives.entries.every((e) => !e.archived && e.liveUntilLedgerSeq !== null)
    if (
      allLive &&
      !needsBackupRentRenewal(lives.minLiveUntilLedger, lives.latestLedger)
    ) {
      await deps.recordResult({
        userId: item.userId,
        ok: true,
        minLiveUntilLedger: lives.minLiveUntilLedger!,
        verifiedAtLedger: lives.latestLedger,
        coveredEntries: lives.entries.length,
        now: deps.now,
      })
      summary.alreadyPaid += 1
      continue
    }

    try {
      await deps.claim({ userId: item.userId, now: deps.now })
    } catch (err) {
      const code = errorCodeOf(err)
      if (code === 'BACKUP_RENT_IN_PROGRESS') {
        summary.skippedInProgress += 1
        continue
      }
      if (code === 'BACKUP_POOL_EXHAUSTED') {
        await deps.recordResult({
          userId: item.userId,
          ok: false,
          error: 'BACKUP_POOL_EXHAUSTED',
          estimatedFeeStroops: BACKUP_RENT_MAX_FEE_STROOPS.toString(),
          now: deps.now,
        })
        summary.poolExhausted = true
        summary.failed += 1
        break
      }
      await deps.recordResult({
        userId: item.userId,
        ok: false,
        error: code ?? 'BACKUP_RENT_CLAIM_FAILED',
        now: deps.now,
      })
      summary.failed += 1
      continue
    }

    const paid = await deps.pay({
      keys: keysRes.keys,
      extendTo: BACKUP_RENT_EXTEND_TO_LEDGERS,
      maxFeeStroops: BACKUP_RENT_MAX_FEE_STROOPS,
    })
    if (paid.ok) {
      await deps.recordResult({
        userId: item.userId,
        ok: true,
        minLiveUntilLedger: paid.minLiveUntilLedger,
        verifiedAtLedger: paid.verifiedAtLedger,
        coveredEntries: paid.entries.length,
        actualFeeStroops: paid.feeStroops,
        txHash: paid.txHash,
        now: deps.now,
      })
      summary.paid += 1
    } else if (paid.stage === 'pending') {
      // Outcome unknown (answer lost / timed out): leave the per-account
      // pending reservation in place so no duplicate payment starts during the
      // pending window, and a later sweep checks the 5 end dates first.
      summary.skippedInProgress += 1
    } else {
      await deps.recordResult({
        userId: item.userId,
        ok: false,
        error: paid.code,
        ...(BigInt(paid.feeStroops) > BigInt(0)
          ? { actualFeeStroops: paid.feeStroops }
          : {}),
        ...(paid.estimatedFeeStroops !== undefined
          ? { estimatedFeeStroops: paid.estimatedFeeStroops }
          : {}),
        ...(paid.txHash !== undefined ? { txHash: paid.txHash } : {}),
        now: deps.now,
      })
      summary.failed += 1
    }
  }
  return summary
}

/** Default live helper reading rent lives via `readRentLives` on a server. */
export { payBackupRent, readRentLives }
