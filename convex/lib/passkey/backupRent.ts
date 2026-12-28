/**
 * 90-day rent-ahead helpers and parameterized Soroban footprint sender for
 * passkey accounts with a backup signer.
 *
 * Pure and parameterized with `rpcUrl` / `server`, `passphrase`, and
 * `sponsor: Keypair` so local ledger tests can run the exact sending code
 * against a throwaway network without touching any public network.
 *
 * Hard invariants:
 * 1. Entries are always computed server-side from the account's complete
 *    reading and known active signers (`backupRentKeys`):
 *    - `instanceKey(account)`, plus `ruleKey(account, rule.id)` and
 *      `signerKey(account, rule.signerIds[0])` (from the reading, never `rule.id`)
 *      for each active healthy rule only.
 *    - 5 entries when 2 keys are active; 3 entries after a removal or after
 *      `backup_expire` (never includes removed or ended keys).
 *    - The client never names an entry.
 * 2. Own cap `BACKUP_RENT_MAX_FEE_STROOPS = 25_000_000` (2.5 test XLM),
 *    charged to the `'add'` pool. Before signing/sending, simulated total fee
 *    must fit within the cap; resource fee gets a ×1.5 margin capped at ceiling.
 * 3. `ExtendFootprintTTL` silently skips expired entries while returning
 *    `SUCCESS`. Every `ExtendFootprintTTL` must therefore be followed by a
 *    fresh `getLedgerEntries` read checking every entry's `liveUntilLedgerSeq`.
 *    Any missing or expired entry triggers `RestoreFootprint` (read-write
 *    footprint of all entries) followed by `ExtendFootprintTTL` and a fresh
 *    verification read.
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
  type Account,
  type Transaction,
} from '@stellar/stellar-sdk'
import { sponsorSendingStopped } from '../sponsor/policy'
import {
  BACKUP_SIGNED_FEE_MARGIN_DEN,
  BACKUP_SIGNED_FEE_MARGIN_NUM,
  backupError,
  waitForBackupSponsorTurn,
  type BackupSponsorPriority,
} from './backupSponsor'
import {
  classifyRules,
  instanceKey,
  ruleKey,
  signerKey,
  type KnownSigner,
  type RulesReading,
} from './rules'

/** 90 days at ~5 s/ledger. */
export const BACKUP_RENT_EXTEND_TO_LEDGERS = 1_555_200
/** Renew back to 90 days once fewer than 45 days remain. */
export const BACKUP_RENT_RENEW_BELOW_LEDGERS = 777_600
/** Own fee ceiling for 90-day rent-ahead (`add` pool). */
export const BACKUP_RENT_MAX_FEE_STROOPS = BigInt(25_000_000)
/**
 * Pre-passkey estimate factor: 90-day rent for 5 entries costs ~14–16x an
 * unsigned `remove_context_rule(0)` simulation, so ×17 provides a conservative
 * pre-passkey check before the second device creates a key.
 */
export const BACKUP_UNSIGNED_RENT_FEE_MULTIPLIER = BigInt(17)
/** Small fixed batch size for daily renewal sweeps. */
export const BACKUP_RENT_DAILY_BATCH = 20

export function estimateBackupRentFromUnsignedRemoval(
  unsignedRemoveFeeStroops: bigint
): bigint {
  if (unsignedRemoveFeeStroops <= BigInt(0)) {
    backupError(
      'BACKUP_INVALID_FEE',
      'Unsigned removal fee estimate must be positive.'
    )
  }
  return unsignedRemoveFeeStroops * BACKUP_UNSIGNED_RENT_FEE_MULTIPLIER
}

export function needsBackupRentRenewal(
  minLiveUntilLedger: number | null | undefined,
  currentLedger: number
): boolean {
  if (
    minLiveUntilLedger === null ||
    minLiveUntilLedger === undefined ||
    !Number.isInteger(minLiveUntilLedger)
  ) {
    return true
  }
  return minLiveUntilLedger - currentLedger < BACKUP_RENT_RENEW_BELOW_LEDGERS
}

export type BackupRentKeysResult =
  | {
      ok: true
      keys: string[]
      healthyRuleIds: number[]
      signerIds: number[]
    }
  | {
      ok: false
      reason: 'incomplete' | 'wasm_mismatch' | 'no_healthy_rules'
      keys: []
    }

/**
 * Computes the exact persistent ledger keys whose rent Quilltip pays ahead,
 * strictly from the server's complete reading and known active signers:
 * - Instance + `(ContextRuleData(rule.id), SignerData(rule.signerIds[0]))` for
 *   every active healthy rule ONLY.
 * - Excludes removed rules, ended (`validUntil < ledger`) rules, and unknown
 *   active rules.
 */
export function backupRentKeys(input: {
  account: string
  reading: RulesReading
  expectedWasmHash: string
  verifierContractId: string
  knownSigners: readonly KnownSigner[]
}): BackupRentKeysResult {
  if (input.reading.state !== 'complete') {
    return { ok: false, reason: 'incomplete', keys: [] }
  }
  const classification = classifyRules(input.reading, {
    expectedWasmHash: input.expectedWasmHash,
    verifierContractId: input.verifierContractId,
    knownSigners: input.knownSigners,
  })
  if (!classification.wasmMatches) {
    return { ok: false, reason: 'wasm_mismatch', keys: [] }
  }
  if (classification.healthy.length === 0) {
    return { ok: false, reason: 'no_healthy_rules', keys: [] }
  }
  const seen = new Set<string>()
  const keys: string[] = []
  const push = (k: string) => {
    if (!seen.has(k)) {
      seen.add(k)
      keys.push(k)
    }
  }
  push(instanceKey(input.account))
  const healthyRuleIds: number[] = []
  const signerIds: number[] = []
  for (const h of classification.healthy) {
    const sid = h.rule.signerIds[0]
    if (sid === undefined || !Number.isInteger(sid)) continue
    healthyRuleIds.push(h.rule.id)
    signerIds.push(sid)
    push(ruleKey(input.account, h.rule.id))
    push(signerKey(input.account, sid))
  }
  if (healthyRuleIds.length === 0) {
    return { ok: false, reason: 'no_healthy_rules', keys: [] }
  }
  return { ok: true, keys, healthyRuleIds, signerIds }
}

/** Minimal RPC surface required for rent payment and liveUntil verification. */
export type BackupRentServer = {
  getAccount(address: string): Promise<Account>
  getLedgerEntries(...keys: xdr.LedgerKey[]): Promise<{
    latestLedger: number
    entries?: {
      key: xdr.LedgerKey | string
      liveUntilLedgerSeq?: number
    }[]
  }>
  simulateTransaction(
    tx: Transaction
  ): Promise<rpc.Api.SimulateTransactionResponse>
  sendTransaction(tx: Transaction): Promise<rpc.Api.SendTransactionResponse>
  getTransaction(hash: string): Promise<rpc.Api.GetTransactionResponse>
}

export type BackupRentDeps = {
  /** Pass `rpcUrl` to build a standard `rpc.Server`, OR pass `server` directly. */
  rpcUrl?: string
  server?: BackupRentServer
  passphrase: string
  sponsor: Keypair
  pollMs?: number
  confirmTimeoutMs?: number
}

export type RentEntryLife = {
  key: string
  liveUntilLedgerSeq: number | null
  archived: boolean
}

export type RentLivesReading = {
  latestLedger: number
  entries: RentEntryLife[]
  minLiveUntilLedger: number | null
}

function keyToB64(k: xdr.LedgerKey | string): string {
  return typeof k === 'string' ? k : k.toXDR('base64')
}

export async function readRentLives(
  server: Pick<BackupRentServer, 'getLedgerEntries'>,
  keys: readonly string[]
): Promise<RentLivesReading> {
  const xdrKeys = keys.map((k) => xdr.LedgerKey.fromXDR(k, 'base64'))
  const res = await server.getLedgerEntries(...xdrKeys)
  const latestLedger = Number(res.latestLedger)
  const byKey = new Map<string, number | null>()
  for (const e of res.entries ?? []) {
    const b64 = keyToB64(e.key)
    const live =
      typeof e.liveUntilLedgerSeq === 'number' &&
      Number.isInteger(e.liveUntilLedgerSeq)
        ? e.liveUntilLedgerSeq
        : null
    byKey.set(b64, live)
  }
  const entries: RentEntryLife[] = keys.map((key) => {
    const live = byKey.has(key) ? (byKey.get(key) ?? null) : null
    const archived = live === null || live < latestLedger
    return { key, liveUntilLedgerSeq: live, archived }
  })
  const minLiveUntilLedger = entries.every(
    (e) => !e.archived && e.liveUntilLedgerSeq !== null
  )
    ? Math.min(...entries.map((e) => e.liveUntilLedgerSeq!))
    : null
  return { latestLedger, entries, minLiveUntilLedger }
}

export type VerifyRentResult = {
  ok: boolean
  expiredKeys: string[]
  unextendedKeys: string[]
  minLiveUntilLedger: number | null
}

/**
 * Verifies post-transaction `liveUntilLedgerSeq` values for all rent entries.
 * Catches `ExtendFootprintTTL` silently skipping expired entries while saying
 * `SUCCESS`.
 */
export function verifyRentExtended(
  lives: RentLivesReading,
  landLedger: number,
  extendTo = BACKUP_RENT_EXTEND_TO_LEDGERS
): VerifyRentResult {
  const targetMin = landLedger + extendTo
  const expiredKeys: string[] = []
  const unextendedKeys: string[] = []
  for (const e of lives.entries) {
    if (e.archived || e.liveUntilLedgerSeq === null) {
      expiredKeys.push(e.key)
    } else if (e.liveUntilLedgerSeq < targetMin) {
      unextendedKeys.push(e.key)
    }
  }
  const ok = expiredKeys.length === 0 && unextendedKeys.length === 0
  return {
    ok,
    expiredKeys,
    unextendedKeys,
    minLiveUntilLedger: ok ? lives.minLiveUntilLedger : null,
  }
}

function readFeeCharged(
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
    // Fall back to the submitted max fee so the pool never under-counts.
  }
  return fallback
}

type OpRunResult =
  | { ok: true; txHash: string; ledger: number; feeStroops: bigint }
  | {
      ok: false
      stage: 'simulate' | 'cap' | 'send' | 'pending' | 'failed'
      code: string
      detail?: string
      txHash?: string
      estimatedFeeStroops?: bigint
      feeStroops: bigint
    }

function resolveServer(deps: BackupRentDeps): BackupRentServer {
  if (deps.server) return deps.server
  if (!deps.rpcUrl) {
    throw new Error('payBackupRent requires either server or rpcUrl')
  }
  return new rpc.Server(deps.rpcUrl, {
    allowHttp: deps.rpcUrl.startsWith('http://'),
  }) as unknown as BackupRentServer
}

async function runFootprintTx(
  server: BackupRentServer,
  deps: Pick<
    BackupRentDeps,
    'passphrase' | 'sponsor' | 'pollMs' | 'confirmTimeoutMs'
  >,
  spec: {
    kind: 'extend' | 'restore'
    keys: readonly string[]
    extendTo: number
    capStroops: bigint
    opId?: string
    acquireTurn?: () => Promise<boolean>
    waitForTurn?: (
      opId: string,
      priority: BackupSponsorPriority
    ) => Promise<void>
  }
): Promise<OpRunResult> {
  const xdrKeys = spec.keys.map((k) => xdr.LedgerKey.fromXDR(k, 'base64'))
  const source = await server.getAccount(deps.sponsor.publicKey())
  const baseFootprint =
    spec.kind === 'extend'
      ? new SorobanDataBuilder().setReadOnly(xdrKeys).build()
      : new SorobanDataBuilder().setReadWrite(xdrKeys).build()
  const op =
    spec.kind === 'extend'
      ? Operation.extendFootprintTtl({ extendTo: spec.extendTo })
      : Operation.restoreFootprint({})
  const unsigned = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: deps.passphrase,
  })
    .addOperation(op)
    .setSorobanData(baseFootprint)
    .setTimeout(120)
    .build()

  const sim = await server.simulateTransaction(unsigned)
  if (rpc.Api.isSimulationError(sim) || !('transactionData' in sim)) {
    return {
      ok: false,
      stage: 'simulate',
      code: 'RENT_SIM_FAILED',
      detail: 'error' in sim ? String(sim.error) : 'simulation failed',
      feeStroops: BigInt(0),
    }
  }

  const simData = sim.transactionData.build()
  const simResourceFee = BigInt(simData.resourceFee)
  const inclusionFee = BigInt(BASE_FEE)
  const totalSimFee = inclusionFee + simResourceFee
  if (totalSimFee > spec.capStroops) {
    return {
      ok: false,
      stage: 'cap',
      code: 'BACKUP_FEE_OVER_CAP',
      detail: `Simulated fee ${totalSimFee} exceeds cap ${spec.capStroops}`,
      estimatedFeeStroops: totalSimFee,
      feeStroops: BigInt(0),
    }
  }

  const maxResourceFee =
    spec.capStroops > inclusionFee ? spec.capStroops - inclusionFee : BigInt(0)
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

  // Take a turn in the sponsor line before reading the fresh sequence number
  // so another sponsor transaction landing during the wait cannot stale it.
  if (spec.acquireTurn) {
    const gotTurn = await spec.acquireTurn()
    if (!gotTurn) {
      return {
        ok: false,
        stage: 'send',
        code: 'BACKUP_RENT_LINE_BUSY',
        detail:
          'The sponsor sending line is busy; rent payment will try again later.',
        feeStroops: BigInt(0),
      }
    }
  } else if (spec.opId) {
    await (spec.waitForTurn ?? waitForBackupSponsorTurn)(spec.opId, 'normal')
  }

  // Rebuild with fresh sequence from the same `source` object without
  // double-incrementing its sequence number.
  const freshSource = await server.getAccount(deps.sponsor.publicKey())
  const finalTx = new TransactionBuilder(freshSource, {
    fee: BASE_FEE,
    networkPassphrase: deps.passphrase,
  })
    .addOperation(op)
    .setSorobanData(bufferedData)
    .setTimeout(120)
    .build()
  finalTx.sign(deps.sponsor)

  const submittedMaxFee = BigInt(finalTx.fee)
  const txHash = Buffer.from(finalTx.hash()).toString('hex')
  if (sponsorSendingStopped()) {
    return {
      ok: false,
      stage: 'send',
      code: 'SPONSOR_SENDING_STOPPED',
      detail: 'All sponsored sending is stopped.',
      txHash,
      feeStroops: BigInt(0),
    }
  }
  let sent: Awaited<ReturnType<BackupRentServer['sendTransaction']>>
  try {
    sent = await server.sendTransaction(finalTx)
  } catch (err) {
    // Once sendTransaction has been invoked, the envelope may have reached
    // the network; treat a transport/read error as pending so the ceiling
    // stays booked until the next run verifies entry end dates.
    return {
      ok: false,
      stage: 'pending',
      code: 'RENT_PENDING',
      detail: err instanceof Error ? err.message : String(err),
      txHash,
      feeStroops: submittedMaxFee,
    }
  }
  if (sent.status === 'ERROR') {
    return {
      ok: false,
      stage: 'send',
      code: 'RENT_SEND_ERROR',
      detail: sent.errorResult ? String(sent.errorResult) : 'send rejected',
      txHash,
      feeStroops: BigInt(0),
    }
  }
  if (sent.status === 'TRY_AGAIN_LATER') {
    return {
      ok: false,
      stage: 'send',
      code: 'RENT_TRY_AGAIN_LATER',
      detail: 'RPC returned TRY_AGAIN_LATER; transaction was not accepted',
      txHash,
      feeStroops: BigInt(0),
    }
  }
  if (sent.status !== 'PENDING' && sent.status !== 'DUPLICATE') {
    return {
      ok: false,
      stage: 'send',
      code: 'RENT_SEND_REJECTED',
      detail: `Unexpected sendTransaction status: ${String(sent.status)}`,
      txHash,
      feeStroops: BigInt(0),
    }
  }

  const pollMs = deps.pollMs ?? 1_000
  const deadline = Date.now() + (deps.confirmTimeoutMs ?? 45_000)
  while (true) {
    let got: Awaited<ReturnType<BackupRentServer['getTransaction']>>
    try {
      got = await server.getTransaction(txHash)
    } catch (err) {
      return {
        ok: false,
        stage: 'pending',
        code: 'RENT_PENDING',
        detail: err instanceof Error ? err.message : String(err),
        txHash,
        feeStroops: submittedMaxFee,
      }
    }
    if (got.status === 'SUCCESS') {
      const fee = readFeeCharged(got, submittedMaxFee)
      return { ok: true, txHash, ledger: got.ledger, feeStroops: fee }
    }
    if (got.status === 'FAILED') {
      const fee = readFeeCharged(got, submittedMaxFee)
      return {
        ok: false,
        stage: 'failed',
        code: 'RENT_TX_FAILED',
        txHash,
        feeStroops: fee,
      }
    }
    if (Date.now() >= deadline) {
      // Fee not yet known -> caller books submitted max fee / cap until known.
      return {
        ok: false,
        stage: 'pending',
        code: 'RENT_PENDING',
        txHash,
        feeStroops: submittedMaxFee,
      }
    }
    await new Promise((r) => setTimeout(r, pollMs))
  }
}

export type PayBackupRentResult =
  | {
      ok: true
      restored: boolean
      txHash: string
      restoreTxHash?: string
      ledger: number
      feeStroops: string
      minLiveUntilLedger: number
      verifiedAtLedger: number
      entries: RentEntryLife[]
    }
  | {
      ok: false
      stage:
        | 'empty'
        | 'simulate'
        | 'cap'
        | 'send'
        | 'pending'
        | 'failed'
        | 'verify_skipped'
        | 'restore_failed'
        | 'extend_after_restore_failed'
        | 'verify_failed'
      code: string
      detail?: string
      txHash?: string
      restoreTxHash?: string
      feeStroops: string
      estimatedFeeStroops?: string
      expiredKeys?: string[]
      unextendedKeys?: string[]
      entries?: RentEntryLife[]
    }

/**
 * Sends `ExtendFootprintTTL` (sponsor-signed, no passkey), always re-reads
 * every entry's `liveUntilLedgerSeq`, and if any entry was expired/skipped,
 * restores all entries via `RestoreFootprint` (read-write) and extends again
 * before re-verifying every `liveUntilLedgerSeq`.
 */
export async function payBackupRent(
  deps: BackupRentDeps,
  input: {
    keys: readonly string[]
    extendTo?: number
    maxFeeStroops?: bigint
    /** Defaults to `true`. Set `false` in tests to assert detection alone. */
    autoRestore?: boolean
    /** Key for the sponsor sending line (`rent:<userId>`). */
    opId?: string
    /** Acquires a fresh free sponsor turn right before each additional transaction (`restore`, `extend2`). */
    onBeforeExtraTx?: () => Promise<boolean>
    /** Releases the current free sponsor turn right after a transaction finishes without remaining pending. */
    onAfterTx?: () => Promise<void>
    waitForTurn?: (
      opId: string,
      priority: BackupSponsorPriority
    ) => Promise<void>
  }
): Promise<PayBackupRentResult> {
  if (input.keys.length === 0) {
    return {
      ok: false,
      stage: 'empty',
      code: 'RENT_NO_KEYS',
      feeStroops: '0',
    }
  }
  const server = resolveServer(deps)
  const extendTo = input.extendTo ?? BACKUP_RENT_EXTEND_TO_LEDGERS
  const cap = input.maxFeeStroops ?? BACKUP_RENT_MAX_FEE_STROOPS
  const autoRestore = input.autoRestore ?? true

  const extend1 = await runFootprintTx(server, deps, {
    kind: 'extend',
    keys: input.keys,
    extendTo,
    capStroops: cap,
    opId: input.opId,
    waitForTurn: input.waitForTurn,
  })
  if (extend1.ok || extend1.stage !== 'pending') {
    await input.onAfterTx?.()
  }
  if (!extend1.ok) {
    return {
      ok: false,
      stage: extend1.stage,
      code: extend1.code,
      detail: extend1.detail,
      txHash: extend1.txHash,
      feeStroops: extend1.feeStroops.toString(),
      ...(extend1.estimatedFeeStroops !== undefined
        ? { estimatedFeeStroops: extend1.estimatedFeeStroops.toString() }
        : {}),
    }
  }

  // Step 2: ALWAYS re-read every entry's liveUntilLedgerSeq after SUCCESS.
  let read1: RentLivesReading
  try {
    read1 = await readRentLives(server, input.keys)
  } catch (err) {
    return {
      ok: false,
      stage: 'pending',
      code: 'RENT_PENDING',
      detail: err instanceof Error ? err.message : String(err),
      txHash: extend1.txHash,
      feeStroops: extend1.feeStroops.toString(),
    }
  }
  const verify1 = verifyRentExtended(read1, extend1.ledger, extendTo)
  if (verify1.ok) {
    return {
      ok: true,
      restored: false,
      txHash: extend1.txHash,
      ledger: extend1.ledger,
      feeStroops: extend1.feeStroops.toString(),
      minLiveUntilLedger: verify1.minLiveUntilLedger!,
      verifiedAtLedger: read1.latestLedger,
      entries: read1.entries,
    }
  }

  // Step 3: at least one entry had expired/run out and ExtendFootprintTTL
  // silently skipped it while reporting SUCCESS.
  if (verify1.expiredKeys.length > 0) {
    if (!autoRestore) {
      return {
        ok: false,
        stage: 'verify_skipped',
        code: 'RENT_ENTRY_EXPIRED',
        txHash: extend1.txHash,
        feeStroops: extend1.feeStroops.toString(),
        expiredKeys: verify1.expiredKeys,
        unextendedKeys: verify1.unextendedKeys,
        entries: read1.entries,
      }
    }
    const remCap1 =
      cap > extend1.feeStroops ? cap - extend1.feeStroops : BigInt(0)
    const restore = await runFootprintTx(server, deps, {
      kind: 'restore',
      keys: input.keys,
      extendTo,
      capStroops: remCap1,
      opId: input.opId,
      acquireTurn: input.onBeforeExtraTx,
      waitForTurn: input.waitForTurn,
    })
    if (
      restore.ok ||
      (restore.stage !== 'pending' && restore.code !== 'BACKUP_RENT_LINE_BUSY')
    ) {
      await input.onAfterTx?.()
    }
    const spentAfterRestore = extend1.feeStroops + restore.feeStroops
    if (!restore.ok) {
      return {
        ok: false,
        stage: restore.stage === 'pending' ? 'pending' : 'restore_failed',
        code: restore.code,
        detail: restore.detail,
        txHash: extend1.txHash,
        restoreTxHash: restore.txHash,
        feeStroops: spentAfterRestore.toString(),
        expiredKeys: verify1.expiredKeys,
        entries: read1.entries,
      }
    }
    const remCap2 =
      cap > spentAfterRestore ? cap - spentAfterRestore : BigInt(0)
    const extend2 = await runFootprintTx(server, deps, {
      kind: 'extend',
      keys: input.keys,
      extendTo,
      capStroops: remCap2,
      opId: input.opId,
      acquireTurn: input.onBeforeExtraTx,
      waitForTurn: input.waitForTurn,
    })
    if (
      extend2.ok ||
      (extend2.stage !== 'pending' && extend2.code !== 'BACKUP_RENT_LINE_BUSY')
    ) {
      await input.onAfterTx?.()
    }
    const totalSpent = spentAfterRestore + extend2.feeStroops
    if (!extend2.ok) {
      return {
        ok: false,
        stage:
          extend2.stage === 'pending'
            ? 'pending'
            : 'extend_after_restore_failed',
        code: extend2.code,
        detail: extend2.detail,
        txHash: extend2.txHash ?? extend1.txHash,
        restoreTxHash: restore.txHash,
        feeStroops: totalSpent.toString(),
      }
    }
    let read2: RentLivesReading
    try {
      read2 = await readRentLives(server, input.keys)
    } catch (err) {
      return {
        ok: false,
        stage: 'pending',
        code: 'RENT_PENDING',
        detail: err instanceof Error ? err.message : String(err),
        txHash: extend2.txHash,
        restoreTxHash: restore.txHash,
        feeStroops: totalSpent.toString(),
      }
    }
    const verify2 = verifyRentExtended(read2, extend2.ledger, extendTo)
    if (!verify2.ok) {
      return {
        ok: false,
        stage: 'verify_failed',
        code: 'RENT_UNVERIFIED',
        txHash: extend2.txHash,
        restoreTxHash: restore.txHash,
        feeStroops: totalSpent.toString(),
        expiredKeys: verify2.expiredKeys,
        unextendedKeys: verify2.unextendedKeys,
        entries: read2.entries,
      }
    }
    return {
      ok: true,
      restored: true,
      txHash: extend2.txHash,
      restoreTxHash: restore.txHash,
      ledger: extend2.ledger,
      feeStroops: totalSpent.toString(),
      minLiveUntilLedger: verify2.minLiveUntilLedger!,
      verifiedAtLedger: read2.latestLedger,
      entries: read2.entries,
    }
  }

  return {
    ok: false,
    stage: 'verify_failed',
    code: 'RENT_UNVERIFIED',
    txHash: extend1.txHash,
    feeStroops: extend1.feeStroops.toString(),
    expiredKeys: verify1.expiredKeys,
    unextendedKeys: verify1.unextendedKeys,
    entries: read1.entries,
  }
}

/**
 * Runs one bounded daily renewal batch: fetches at most `limit` due accounts
 * with a living backup key, and makes zero external/RPC calls when none exist.
 */
export async function runDailyBackupRentBatch<T>(opts: {
  listDue: (limit: number) => Promise<readonly T[]>
  renewOne: (item: T) => Promise<{ ok: boolean }>
  limit?: number
}): Promise<{ checked: number; renewed: number; failed: number }> {
  const due = await opts.listDue(opts.limit ?? BACKUP_RENT_DAILY_BATCH)
  if (due.length === 0) {
    return { checked: 0, renewed: 0, failed: 0 }
  }
  let renewed = 0
  let failed = 0
  for (const item of due) {
    const res = await opts.renewOne(item)
    if (res.ok) renewed += 1
    else failed += 1
  }
  return { checked: due.length, renewed, failed }
}
