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
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { sponsorSendingStopped } from '../sponsor/policy'
import {
  BACKUP_ADD_MAX_FEE_STROOPS,
  BACKUP_EXPIRE_MAX_TIME_S,
  BACKUP_RECOVERY_MAX_FEE_STROOPS,
  BACKUP_SIGNED_FEE_MARGIN_DEN,
  BACKUP_SIGNED_FEE_MARGIN_NUM,
  BACKUP_SUBMIT_TIME_BOUND_S,
  bufferedSignedBackupFee,
  buildBackupHostFunction,
  estimateBackupFeeFromUnsigned,
  waitForBackupSponsorTurn,
  type BackupInvocationSpec,
  type BackupSponsorPriority,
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
import { BACKUP_RECOVERY_LATER_RESERVE_STROOPS } from './removalPlan'
import {
  classifyRules,
  instanceKey,
  ruleKey,
  signerKey,
  type KnownSigner,
  type RulesReading,
} from './rules'

/** Any valid Stellar account works as the source of a read-only view simulation. */
const VIEW_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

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
  getAccountEntry?(address: string): Promise<{ balance: unknown }>
}

function isTxBadSeqResult(errorResult: unknown): boolean {
  if (!errorResult || typeof errorResult !== 'object') return false
  const r = (errorResult as { result?: unknown }).result
  if (typeof r === 'function') {
    try {
      const inner = (r as () => { switch?: () => { name?: string } })()
      if (inner?.switch?.()?.name === 'txBadSeq') return true
    } catch {
      // Ignore malformed errorResult.
    }
  }
  if (r && typeof r === 'object' && 'type' in r) {
    return (r as { type?: unknown }).type === 'txBadSeq'
  }
  return false
}

/**
 * Reads the sponsor account's native XLM balance in stroops directly from RPC.
 * Falls back to `getLedgerEntries` on `LedgerKey.account` when a minimal test
 * server omits `getAccountEntry`.
 */
export async function readSponsorBalanceStroops(
  server: BackupActionServer,
  sponsorPublicKey: string
): Promise<string> {
  if (typeof server.getAccountEntry === 'function') {
    const entry = await server.getAccountEntry(sponsorPublicKey)
    const raw = (entry as { balance?: unknown }).balance
    const val = typeof raw === 'function' ? (raw as () => unknown)() : raw
    const str = String(val)
    if (/^\d+$/.test(str)) return str
  }
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({
      accountId: Keypair.fromPublicKey(sponsorPublicKey).xdrPublicKey(),
    })
  )
  const res = await server.getLedgerEntries(key)
  const first = res.entries?.[0] as
    | { val?: xdr.LedgerEntryData | string }
    | undefined
  if (!first?.val) {
    throw new Error('Sponsor account ledger entry not found.')
  }
  const data =
    typeof first.val === 'string'
      ? xdr.LedgerEntryData.fromXDR(first.val, 'base64')
      : first.val
  if (data.type !== 'account') {
    throw new Error('Ledger entry is not an account entry.')
  }
  const str = String(data.value.balance)
  if (!/^\d+$/.test(str)) {
    throw new Error('Could not parse sponsor balance stroops.')
  }
  return str
}

/**
 * Verifies right before each removal submission that the staying passkey is
 * still usable on the ledger:
 * - complete account reading whose wasm matches the account's own hash;
 * - approver's rule is healthy (`Default`, no end date, 1 External signer, no
 *   policy);
 * - all three persistent entries (`instanceKey`, `ruleKey`, `signerKey`) live
 *   strictly past `requiredLivePastLedger` (the approval's last ledger).
 * Any read failure or expiry returns `{ usable: false }` so nothing is sent.
 */
export async function isSurvivorUsableForLedger(
  server: Pick<BackupActionServer, 'getLedgerEntries'>,
  input: {
    account: string
    reading: RulesReading
    expectedWasmHash: string
    verifierContractId: string
    approverCredentialId: string
    approverPublicKeyRaw: string
    approverRuleId: number
    requiredLivePastLedger: number
  }
): Promise<
  | { usable: true; minLiveUntilLedger: number }
  | { usable: false; reason: string }
> {
  if (input.reading.state !== 'complete') {
    return { usable: false, reason: 'reading_incomplete' }
  }
  const classification = classifyRules(input.reading, {
    expectedWasmHash: input.expectedWasmHash,
    verifierContractId: input.verifierContractId,
    knownSigners: [
      {
        credentialId: input.approverCredentialId,
        publicKeyRaw: input.approverPublicKeyRaw,
      },
    ],
  })
  if (!classification.wasmMatches) {
    return { usable: false, reason: 'wasm_mismatch' }
  }
  const approverHealthy = classification.healthy.find(
    (h) =>
      h.credentialId === input.approverCredentialId &&
      h.rule.id === input.approverRuleId
  )
  if (!approverHealthy) {
    return { usable: false, reason: 'approver_rule_unhealthy' }
  }
  const signerId = approverHealthy.rule.signerIds[0]
  if (signerId === undefined || !Number.isInteger(signerId)) {
    return { usable: false, reason: 'approver_signer_missing' }
  }
  const keys = [
    instanceKey(input.account),
    ruleKey(input.account, input.approverRuleId),
    signerKey(input.account, signerId),
  ]
  try {
    const lives = await readRentLives(server, keys)
    if (
      lives.entries.length !== 3 ||
      lives.minLiveUntilLedger === null ||
      lives.entries.some((e) => e.archived || e.liveUntilLedgerSeq === null)
    ) {
      return { usable: false, reason: 'survivor_entry_archived' }
    }
    if (lives.minLiveUntilLedger <= input.requiredLivePastLedger) {
      return { usable: false, reason: 'survivor_ttl_too_short' }
    }
    return { usable: true, minLiveUntilLedger: lives.minLiveUntilLedger }
  } catch {
    return { usable: false, reason: 'survivor_read_failed' }
  }
}

/**
 * Read-only view of `Tab.account(reader).next_key_id` requiring no sponsor
 * secret and no `SPONSOR_ENABLED` switch. A reader with no Tab account (`None`)
 * returns `{ nextKeyId: 0, readAtLedger }` so recovery can always reopen.
 */
export async function readTabNextKeyId(
  server: Pick<BackupActionServer, 'simulateTransaction'>,
  input: {
    tabContractId: string
    passphrase: string
    account: string
  }
): Promise<{ nextKeyId: number; readAtLedger: number } | null> {
  try {
    const tx = new TransactionBuilder(new Account(VIEW_SOURCE, '0'), {
      fee: BASE_FEE,
      networkPassphrase: input.passphrase,
    })
      .addOperation(
        new Contract(input.tabContractId).call(
          'account',
          new Address(input.account).toScVal()
        )
      )
      .setTimeout(30)
      .build()
    const sim = await server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim) || rpc.Api.isSimulationRestore(sim)) {
      return null
    }
    const readAtLedger = Number(sim.latestLedger)
    if (!Number.isInteger(readAtLedger) || readAtLedger <= 0) return null
    const retval = sim.result?.retval
    if (!retval || retval.type === 'scvVoid') {
      return { nextKeyId: 0, readAtLedger }
    }
    const native = scValToNative(retval) as unknown
    if (native === null || native === undefined) {
      return { nextKeyId: 0, readAtLedger }
    }
    if (typeof native === 'object' && 'next_key_id' in native) {
      const n = Number((native as { next_key_id: unknown }).next_key_id)
      if (Number.isInteger(n) && n >= 0) {
        return { nextKeyId: n, readAtLedger }
      }
    }
    return null
  } catch {
    return null
  }
}

/**
 * Waits until Stellar advances strictly past `afterLedger` (bounded by
 * `timeoutMs`, default 15 s) and reads only `Tab.account(reader).next_key_id`,
 * reusing the caller's already-completed rules reading so recovery/drift
 * reopening completes on the very next ledger instead of retrying both reads
 * in the same ledger.
 */
export async function readTabNextKeyIdAfterLedger(
  server: Pick<BackupActionServer, 'simulateTransaction'>,
  input: {
    tabContractId: string
    passphrase: string
    account: string
    afterLedger: number
    timeoutMs?: number
    pollMs?: number
  }
): Promise<{ nextKeyId: number; readAtLedger: number } | null> {
  const timeoutMs = input.timeoutMs ?? 15_000
  const pollMs = input.pollMs ?? 1_500
  const deadline = Date.now() + timeoutMs
  while (true) {
    const tabRead = await readTabNextKeyId(server, {
      tabContractId: input.tabContractId,
      passphrase: input.passphrase,
      account: input.account,
    })
    if (tabRead && tabRead.readAtLedger > input.afterLedger) {
      return tabRead
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return null
    await new Promise((r) => setTimeout(r, Math.min(pollMs, remaining)))
  }
}

/**
 * Computes a fresh outer-envelope `maxTime` (Unix seconds) at each resend or
 * queued take-over send so the envelope does not carry an expired `maxTime`
 * from an earlier prepare while the passkey approval is still live.
 */
export function freshBackupEnvelopeMaxTime(input: {
  kind: 'backup_add' | 'backup_remove' | 'backup_expire' | 'backup_rent'
  signatureExpirationLedger: number
  targetValidUntil?: number
  readingLedger: number
  nowMs: number
}): number {
  const nowS = Math.floor(input.nowMs / 1000)
  if (input.kind === 'backup_expire' && input.targetValidUntil !== undefined) {
    const remaining = Math.max(1, input.targetValidUntil - input.readingLedger)
    const boundS = Math.min(
      BACKUP_EXPIRE_MAX_TIME_S,
      Math.max(30, remaining * 4)
    )
    return nowS + boundS
  }
  const remaining = Math.max(
    1,
    input.signatureExpirationLedger - input.readingLedger
  )
  const boundS = Math.min(
    BACKUP_SUBMIT_TIME_BOUND_S,
    Math.max(60, remaining * 6)
  )
  return nowS + boundS
}

/**
 * Probes every transaction hash recorded for a submitted backup/recovery op:
 * - collects any fee actually charged by a `SUCCESS` or `FAILED` transaction;
 * - proves a hash absent ONLY when RPC reports `NOT_FOUND` over a ledger
 *   history window covering `[preparedLedger, signatureExpirationLedger]`.
 */
export async function probeBackupTxHashes(
  server: Pick<BackupActionServer, 'getTransaction'>,
  input: {
    txHashes: readonly string[]
    preparedLedger: number
    signatureExpirationLedger: number
  }
): Promise<{
  observedFeeStroops: string | null
  observedFeeTxHashes: string[]
  provenAbsentTxHashes: string[]
  anyLanded: boolean
}> {
  let totalObservedFee = BigInt(0)
  let anyObservedFee = false
  let anyLanded = false
  const observedFeeTxHashes: string[] = []
  const provenAbsentTxHashes: string[] = []
  for (const hash of input.txHashes) {
    try {
      const got = await server.getTransaction(hash)
      if (got.status === 'SUCCESS' || got.status === 'FAILED') {
        if (got.status === 'SUCCESS') anyLanded = true
        const fee = readFeeChargedFromResult(got, BigInt(0))
        if (fee > BigInt(0)) {
          totalObservedFee += fee
          anyObservedFee = true
          observedFeeTxHashes.push(hash)
        }
      } else if (got.status === 'NOT_FOUND') {
        const meta = got as {
          latestLedger?: unknown
          oldestLedger?: unknown
        }
        const latest = Number(meta.latestLedger ?? 0)
        const oldest = Number(meta.oldestLedger ?? Number.MAX_SAFE_INTEGER)
        if (
          Number.isInteger(oldest) &&
          Number.isInteger(latest) &&
          oldest <= input.preparedLedger &&
          latest > input.signatureExpirationLedger
        ) {
          provenAbsentTxHashes.push(hash)
        }
      }
    } catch {
      // Transport error proves nothing about this hash; leave it unproven so
      // pool accounting stays conservative.
    }
  }
  return {
    observedFeeStroops: anyObservedFee ? totalObservedFee.toString() : null,
    observedFeeTxHashes,
    provenAbsentTxHashes,
    anyLanded,
  }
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
      /** True only when RPC explicitly rejected the envelope without queueing it (`TRY_AGAIN_LATER` or `txBadSeq`). */
      notQueued?: boolean
      /** True when claimed after a take-over and waiting for an open old change to be booked. */
      queued?: boolean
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
    /** Optional tighter cap (e.g. a pre-reserved 0.05 XLM cap while sponsor switch is off). */
    maxFeeCapStroops?: bigint
    /**
     * Runs after signed simulation and cap checks, strictly before reading the
     * fresh sponsor sequence number, so the claim and sponsor turn happen
     * before building the final outer envelope.
     */
    onClaimTurn?: (prepared: {
      maxFeeStroops: string
      simFeeStroops: string
    }) => Promise<{ sendNow?: boolean; code?: string } | void>
    onBeforeSend?: (prepared: {
      txHash: string
      maxFeeStroops: string
      simFeeStroops: string
    }) => Promise<{ sendNow?: boolean; code?: string } | void>
  }
): Promise<SubmitSignedBackupResult> {
  const server = resolveActionServer(deps)
  const defaultCap =
    input.spec.kind === 'backup_add'
      ? BACKUP_ADD_MAX_FEE_STROOPS
      : BACKUP_RECOVERY_MAX_FEE_STROOPS
  const cap =
    input.maxFeeCapStroops !== undefined && input.maxFeeCapStroops < defaultCap
      ? input.maxFeeCapStroops
      : defaultCap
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
      detail: `Signed simulation fee ${totalSimFee} exceeds cap ${defaultCap}`,
      estimatedFeeStroops: totalSimFee.toString(),
      feeStroops: '0',
    }
  }
  if (totalSimFee > cap) {
    return {
      ok: false,
      stage: 'cap',
      code: 'BACKUP_FEE_OVER_CAP',
      detail: `Signed simulation fee ${totalSimFee} exceeds active cap ${cap}`,
      estimatedFeeStroops: totalSimFee.toString(),
      feeStroops: '0',
    }
  }

  // When a removal or expiry simulates at or under the 0.05 XLM later-rule
  // reserve, stop the resource-fee margin at 0.05 XLM so the existing reserve
  // covers the signed envelope even when today's recovery pool is empty.
  const marginCap =
    input.spec.kind !== 'backup_add' &&
    totalSimFee <= BACKUP_RECOVERY_LATER_RESERVE_STROOPS &&
    BACKUP_RECOVERY_LATER_RESERVE_STROOPS < cap
      ? BACKUP_RECOVERY_LATER_RESERVE_STROOPS
      : cap
  const maxResourceFee =
    marginCap > inclusionFee ? marginCap - inclusionFee : BigInt(0)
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
  const plannedMaxFee = inclusionFee + bufferedResourceFee

  // Step 2b: Claim the operation / sponsor turn strictly before reading the
  // fresh sponsor sequence number so another send cannot stale it.
  let claimedTurn = false
  if (input.onClaimTurn) {
    try {
      const claimResult = await input.onClaimTurn({
        maxFeeStroops: plannedMaxFee.toString(),
        simFeeStroops: totalSimFee.toString(),
      })
      if (claimResult && claimResult.sendNow === false) {
        return {
          ok: false,
          stage: 'pending',
          code: claimResult.code ?? 'BACKUP_WAITING_TURN',
          queued: true,
          feeStroops: '0',
        }
      }
      claimedTurn = true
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
        feeStroops: '0',
      }
    }
  }

  let finalTx: ReturnType<TransactionBuilder['build']>
  let submittedMaxFee: bigint
  let txHash: string
  try {
    const freshSource = await server.getAccount(deps.sponsor.publicKey())
    finalTx = new TransactionBuilder(freshSource, {
      fee: BASE_FEE,
      networkPassphrase: deps.passphrase,
      timebounds: { minTime: 0, maxTime: input.maxTime },
    })
      .addOperation(op)
      .setSorobanData(bufferedData)
      .build()
    finalTx.sign(deps.sponsor)
    submittedMaxFee = BigInt(finalTx.fee)
    txHash = Buffer.from(finalTx.hash()).toString('hex')
  } catch (err) {
    if (claimedTurn) {
      // The operation is already claimed and `queued`; follow-up will send it
      // once the node answers again, so never report it as failed or throw.
      return {
        ok: false,
        stage: 'pending',
        code: 'BACKUP_WAITING_TURN',
        queued: true,
        detail: err instanceof Error ? err.message : String(err),
        feeStroops: '0',
      }
    }
    throw err
  }

  // Step 3: Commit the submission / txHash mutation only after signed
  // simulation fits cap and the sponsor turn is held.
  if (input.onBeforeSend) {
    try {
      const hookResult = await input.onBeforeSend({
        txHash,
        maxFeeStroops: submittedMaxFee.toString(),
        simFeeStroops: totalSimFee.toString(),
      })
      if (hookResult && hookResult.sendNow === false) {
        return {
          ok: false,
          stage: 'pending',
          code: hookResult.code ?? 'BACKUP_QUEUED_AFTER_TAKEOVER',
          queued: true,
          feeStroops: '0',
        }
      }
    } catch (err) {
      const code =
        typeof (err as { data?: { code?: unknown } })?.data?.code === 'string'
          ? String((err as { data: { code: string } }).data.code)
          : 'BACKUP_CLAIM_FAILED'
      // After our own claim succeeded, `BACKUP_BAD_STATE` from the commit
      // means another run (the line or a follow-up) already sent or landed it.
      if (claimedTurn && code === 'BACKUP_BAD_STATE') {
        return {
          ok: false,
          stage: 'pending',
          code: 'BACKUP_WAITING_TURN',
          queued: true,
          detail: err instanceof Error ? err.message : String(err),
          feeStroops: '0',
        }
      }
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

  // Step 4: Re-check the global stop right before handing the envelope to RPC.
  if (sponsorSendingStopped()) {
    return {
      ok: false,
      stage: 'send',
      code: 'SPONSOR_SENDING_STOPPED',
      detail: 'All sponsored sending is stopped.',
      txHash,
      notQueued: true,
      feeStroops: '0',
    }
  }

  let sent: Awaited<ReturnType<BackupActionServer['sendTransaction']>>
  try {
    sent = await server.sendTransaction(finalTx)
  } catch (err) {
    // Once sendTransaction has been called, the network may have received the
    // transaction; treat a transport throw as pending so follow-up reconciles.
    return {
      ok: false,
      stage: 'pending',
      code: 'BACKUP_TX_PENDING',
      detail: err instanceof Error ? err.message : String(err),
      txHash,
      feeStroops: '0',
    }
  }
  if (sent.status === 'ERROR') {
    const badSeq = isTxBadSeqResult(sent.errorResult)
    return {
      ok: false,
      stage: 'send',
      code: badSeq ? 'BACKUP_TX_BAD_SEQ' : 'BACKUP_SEND_ERROR',
      detail: sent.errorResult ? String(sent.errorResult) : 'send rejected',
      txHash,
      ...(badSeq ? { notQueued: true } : {}),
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
      notQueued: true,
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
    let got: Awaited<ReturnType<BackupActionServer['getTransaction']>>
    try {
      got = await server.getTransaction(txHash)
    } catch (err) {
      return {
        ok: false,
        stage: 'pending',
        code: 'BACKUP_TX_PENDING',
        detail: err instanceof Error ? err.message : String(err),
        txHash,
        feeStroops: '0',
      }
    }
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

/**
 * Rebuilds a fresh outer envelope around the SAME passkey-signed authorization
 * entry (`signedEntryB64`) with a fresh sponsor sequence number, bounded by the
 * claimed operation's reserved cap (`maxFeeCapStroops`). Calls `onBeforeResend`
 * (which persists `newTxHash` in `op.txHashes` and enforces `SPONSOR_SEND_STOP`
 * and `< signatureExpirationLedger`) strictly before sending.
 */
export async function resendSignedBackupCall(
  deps: BackupActionDeps,
  input: {
    spec: BackupInvocationSpec
    signedEntryB64: string
    maxTime: number
    maxFeeCapStroops: bigint
    onBeforeResend: (prepared: {
      newTxHash: string
      maxFeeStroops: string
    }) => Promise<{ sendNow?: boolean; code?: string } | void>
  }
): Promise<SubmitSignedBackupResult> {
  return submitSignedBackupCall(deps, {
    spec: input.spec,
    signedEntryB64: input.signedEntryB64,
    maxTime: input.maxTime,
    maxFeeCapStroops: input.maxFeeCapStroops,
    onBeforeSend: ({ txHash, maxFeeStroops }) =>
      input.onBeforeResend({ newTxHash: txHash, maxFeeStroops }),
  })
}

/** Default backoff between follow-up reconciliation checks. */
export const FOLLOW_UP_RETRY_DELAYS_MS: readonly number[] = [
  15_000, 30_000, 60_000, 120_000, 300_000,
]
/** Cap for the pre-RPC fallback delay of queued or superseded take-over ops. */
export const FOLLOW_UP_TAKEOVER_CAP_MS = 15_000

/**
 * Computes the pre-RPC fallback delay for `followUpBackupOp`.
 * Queued take-over ops and the superseded op they wait for stay capped at
 * 15 s regardless of `attempt` so a transient RPC throw or incomplete read
 * near expiry never backs off to 5 minutes and misses the 110-ledger window.
 */
export function followUpDelayMs(
  attempt: number,
  opts?: { queuedOrSuperseded?: boolean }
): number {
  const idx = Math.max(
    0,
    Math.min(attempt, FOLLOW_UP_RETRY_DELAYS_MS.length - 1)
  )
  const base = FOLLOW_UP_RETRY_DELAYS_MS[idx]!
  return opts?.queuedOrSuperseded
    ? Math.min(FOLLOW_UP_TAKEOVER_CAP_MS, base)
    : base
}

/** Default delays between explicit `notQueued` (`TRY_AGAIN_LATER` / `txBadSeq`) retries. */
export const BACKUP_SPONSOR_LINE_RETRY_DELAYS_MS: readonly number[] = [
  2_000, 4_000, 6_000,
]

/**
 * Single seam for sending and resending a passkey-signed backup or recovery
 * operation through the sponsor account's one-at-a-time transaction line:
 * 1. Requests a turn via `waitForTurn(opId, priority)` before the first send.
 * 2. On explicit `notQueued` (`TRY_AGAIN_LATER` or `txBadSeq`), waits,
 *    re-checks `canRetry()`, requests a fresh turn via `waitForTurn`, and
 *    re-sends the exact same stored signed approval (fresh sponsor sequence
 *    number, fresh envelope `maxTime`, never a second passkey approval).
 * 3. Stops immediately on confirmation, on a non-`notQueued` outcome, on
 *    `SPONSOR_SENDING_STOPPED`, or when `canRetry()` returns `{ ok: false }`.
 */
export async function sendInBackupSponsorLine(input: {
  opId: string
  priority: BackupSponsorPriority
  firstSend: () => Promise<SubmitSignedBackupResult>
  resendSameApproval: (
    previousTxHash: string,
    readingLedger: number
  ) => Promise<SubmitSignedBackupResult>
  canRetry: () => Promise<{ ok: true; readingLedger: number } | { ok: false }>
  waitForTurn?: (opId: string, priority: BackupSponsorPriority) => Promise<void>
  retryDelaysMs?: readonly number[]
  sleep?: (ms: number) => Promise<void>
}): Promise<SubmitSignedBackupResult> {
  const waitTurn = input.waitForTurn ?? waitForBackupSponsorTurn
  const delays = input.retryDelaysMs ?? BACKUP_SPONSOR_LINE_RETRY_DELAYS_MS
  const sleep =
    input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))

  await waitTurn(input.opId, input.priority)
  let result = await input.firstSend()
  for (const delayMs of delays) {
    if (
      result.ok ||
      result.stage !== 'send' ||
      !result.notQueued ||
      result.code === 'SPONSOR_SENDING_STOPPED' ||
      !result.txHash
    ) {
      return result
    }
    if (delayMs > 0) await sleep(delayMs)
    let next: SubmitSignedBackupResult
    try {
      const retry = await input.canRetry()
      if (!retry.ok) return result
      await waitTurn(input.opId, input.priority)
      next = await input.resendSameApproval(result.txHash, retry.readingLedger)
    } catch {
      // The node could not be read before the retry; follow-up sends it later.
      return result
    }
    // If a concurrent follow-up already sent or closed the operation, the
    // resend claim reports `BACKUP_BAD_STATE`; return the prior send result
    // instead of a spurious claim error.
    if (
      !next.ok &&
      next.stage === 'claim' &&
      next.code === 'BACKUP_BAD_STATE'
    ) {
      return result
    }
    result = next
  }
  return result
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
/** Max wall-clock time a rent payment polls for a free sponsor turn before deferring. */
export const BACKUP_RENT_TURN_WAIT_MS = 60_000
/** Delay between free-turn checks for a rent payment. */
export const BACKUP_RENT_TURN_POLL_MS = 5_000

/**
 * Retries a rent free-turn claim every few seconds for up to one minute when
 * the sponsor line is busy (`BACKUP_RENT_LINE_BUSY`), then returns
 * `{ claimed: false }` ("later") without holding a claim or failing the row.
 */
export async function claimBackupRentWhenLineFree<T>(opts: {
  tryClaim: () => Promise<T>
  canContinue?: () => boolean
  maxWaitMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}): Promise<
  | { claimed: true; value: T }
  | { claimed: false; code: 'BACKUP_RENT_LINE_BUSY' }
> {
  const maxWaitMs = opts.maxWaitMs ?? BACKUP_RENT_TURN_WAIT_MS
  const pollMs = opts.pollMs ?? BACKUP_RENT_TURN_POLL_MS
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  const now = opts.now ?? (() => Date.now())
  const startedAt = now()

  while (true) {
    if (opts.canContinue && !opts.canContinue()) {
      return { claimed: false, code: 'BACKUP_RENT_LINE_BUSY' }
    }
    try {
      const value = await opts.tryClaim()
      return { claimed: true, value }
    } catch (err) {
      if (errorCodeOf(err) !== 'BACKUP_RENT_LINE_BUSY') {
        throw err
      }
      if (opts.canContinue && !opts.canContinue()) {
        return { claimed: false, code: 'BACKUP_RENT_LINE_BUSY' }
      }
      const elapsed = now() - startedAt
      if (elapsed >= maxWaitMs) {
        return { claimed: false, code: 'BACKUP_RENT_LINE_BUSY' }
      }
      const waitMs = Math.min(pollMs, maxWaitMs - elapsed)
      if (waitMs > 0) await sleep(waitMs)
    }
  }
}

export async function runDailyBackupRentRenewal<UserId>(deps: {
  now: number
  limit?: number
  verifierContractId: string
  /** The pinned code hash, for an account that stored none at its creation. */
  expectedWasmHash?: string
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
    userId?: UserId
    keys: readonly string[]
    extendTo: number
    maxFeeStroops: bigint
    opId?: string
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
    claimed?: boolean
    now: number
  }) => Promise<unknown>
}): Promise<DailyRentRenewalSummary> {
  const startedAt = Date.now()
  // The time of each step, not of the start: a batch can run for minutes, and
  // the claim of one payment holds for ten minutes from its own start.
  const at = () => deps.now + (Date.now() - startedAt)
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

  let claimed = false
  const renewOne = async (
    item: DailyRentDueItem<UserId>
  ): Promise<'next' | 'stop'> => {
    const ctx = await deps.getAccountContext(item.userId)
    if (!ctx || ctx.knownSigners.length < 2) return 'next'

    const reading = await deps.readAccountRules(ctx.account)
    const keysRes = backupRentKeys({
      account: ctx.account,
      reading,
      expectedWasmHash: ctx.wasmHash || (deps.expectedWasmHash ?? ''),
      verifierContractId: deps.verifierContractId,
      knownSigners: ctx.knownSigners,
    })
    const expectedEntries = 1 + 2 * ctx.knownSigners.length
    if (!keysRes.ok || keysRes.keys.length < expectedEntries) {
      await deps.recordResult({
        userId: item.userId,
        ok: false,
        error: keysRes.ok ? 'RENT_INCOMPLETE_KEYS' : `RENT_${keysRes.reason}`,
        claimed: false,
        now: at(),
      })
      summary.failed += 1
      return 'next'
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
        now: at(),
      })
      summary.alreadyPaid += 1
      return 'next'
    }

    try {
      await deps.claim({ userId: item.userId, now: at() })
      claimed = true
    } catch (err) {
      const code = errorCodeOf(err)
      if (code === 'BACKUP_RENT_LINE_BUSY') {
        summary.skippedInProgress += 1
        return 'stop'
      }
      if (code === 'BACKUP_RENT_IN_PROGRESS') {
        summary.skippedInProgress += 1
        return 'next'
      }
      if (code === 'BACKUP_POOL_EXHAUSTED') {
        await deps.recordResult({
          userId: item.userId,
          ok: false,
          error: 'BACKUP_POOL_EXHAUSTED',
          claimed: false,
          estimatedFeeStroops: BACKUP_RENT_MAX_FEE_STROOPS.toString(),
          now: at(),
        })
        summary.poolExhausted = true
        summary.failed += 1
        return 'stop'
      }
      await deps.recordResult({
        userId: item.userId,
        ok: false,
        error: code ?? 'BACKUP_RENT_CLAIM_FAILED',
        claimed: false,
        now: at(),
      })
      summary.failed += 1
      return 'next'
    }

    const paid = await deps.pay({
      userId: item.userId,
      keys: keysRes.keys,
      extendTo: BACKUP_RENT_EXTEND_TO_LEDGERS,
      maxFeeStroops: BACKUP_RENT_MAX_FEE_STROOPS,
      opId: `rent:${String(item.userId)}`,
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
        now: at(),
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
        now: at(),
      })
      summary.failed += 1
    }
    return 'next'
  }

  for (const item of due) {
    claimed = false
    try {
      if ((await renewOne(item)) === 'stop') break
    } catch {
      // One account whose reading or payment throws must not stop the ones
      // behind it. After a claim the outcome is unknown: the claim stays, and
      // the next run reads the end dates first. Before it, note the failure.
      summary.failed += 1
      if (!claimed) {
        await deps
          .recordResult({
            userId: item.userId,
            ok: false,
            error: 'RENT_READ_FAILED',
            claimed: false,
            now: at(),
          })
          .catch(() => undefined)
      }
    }
  }
  return summary
}

/** Default live helpers and sponsor-line types. */
export {
  payBackupRent,
  readRentLives,
  waitForBackupSponsorTurn,
  type BackupSponsorPriority,
}
