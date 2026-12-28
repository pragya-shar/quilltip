/**
 * Complete on-chain rule reader and safe-rule classifier for smart-account
 * passkey contracts (`stellar-accounts` 0.8.0 / `smart_account_v080.wasm`).
 *
 * Reads every active rule and resolves every referenced `SignerData(sid)` and
 * `PolicyData(pid)` persistent entry with a fail-closed completeness guarantee:
 * - Reads contract instance (`NextId`, `Count`, executable wasm hash) +
 *   `ContextRuleData(0..NextId-1)` in bounded `getLedgerEntries` batches
 *   (<= 200 keys/request), re-checking instance metadata on every page.
 * - Fails closed (`too-many`) above `most` (default 1,000 rules).
 * - Fails closed (`incomplete`) if fewer rules than `Count` are returned or if
 *   any referenced `SignerData(sid)` / `PolicyData(pid)` entry is missing or
 *   archived: never treats a missing entry as "no rule" or "no signer".
 * - Classifies every rule strictly:
 *   1. All four `ContextRuleType` variants (`Default`, `CallContract`,
 *      `CreateContract`, `CreateContractExternalRef`); `CallContract(account)`
 *      has full admin control and is never healthy.
 *   2. Zero-signer policy-only rules are never healthy.
 *   3. Multi-signer rules (`signers.length !== 1`) or rules with any policy
 *      (`policies.length !== 0`) are never healthy.
 *   4. Ended rules (`validUntil !== null && validUntil < reading.ledger`,
 *      strict `<`) stay in `Count` permanently on chain; once proven ended by
 *      a complete reading they are inert and neither block recovery completion
 *      nor trigger drift on later reads.
 *
 * Pure module: takes the `getLedgerEntries` `Ask` function as an argument so
 * callers choose the RPC server and its limits, and tests can run against both
 * deterministic fakes and a real local Stellar network.
 */
import { Buffer } from 'buffer'
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'

export const DEFAULT_RULES_PAGE_SIZE = 200
export const DEFAULT_RULES_SCAN_LIMIT = 1_000
export const DEFAULT_RULES_READ_TRIES = 3

export type ContextRuleTypeName =
  | 'Default'
  | 'CallContract'
  | 'CreateContract'
  | 'CreateContractExternalRef'

export type AccountSigner =
  | {
      kind: 'External'
      verifier: string
      /** Raw signer key bytes as lower-case hex (`pubkey65 || credentialId`). */
      keyHex: string
    }
  | { kind: 'Delegated'; address: string }
  | { kind: 'Unknown' }

export type ResolvedRule = {
  id: number
  type: ContextRuleTypeName | string
  of: string[]
  name: string
  validUntil: number | null
  signerIds: number[]
  policyIds: number[]
  signers: AccountSigner[]
  policies: string[]
}

export type RulesReading =
  | {
      state: 'complete'
      ledger: number
      next: number
      count: number
      wasm: string
      rules: ResolvedRule[]
    }
  | {
      state: 'incomplete'
      ledger: number
      next: number
      count: number
      found: number[]
      missingSigners: number[]
      missingPolicies: number[]
    }
  | { state: 'too-many'; next: number }
  | { state: 'moved' }
  | { state: 'no-account' }

export type LedgerEntriesAnswer = {
  latestLedger: number
  entries: { key: string; xdr: string }[]
}

export type AskLedgerEntries = (keys: string[]) => Promise<LedgerEntriesAnswer>

const sym = (s: string) => xdr.ScVal.scvSymbol(s)

function contractDataKey(
  account: string,
  key: xdr.ScVal,
  durability: 'persistent' | 'temporary' = 'persistent'
): string {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(account).toScAddress(),
      key,
      durability:
        durability === 'persistent'
          ? xdr.ContractDataDurability.persistent
          : xdr.ContractDataDurability.temporary,
    })
  ).toXDR('base64')
}

export function instanceKey(account: string): string {
  return contractDataKey(
    account,
    xdr.ScVal.scvLedgerKeyContractInstance(),
    'persistent'
  )
}

export function ruleKey(account: string, id: number): string {
  return contractDataKey(
    account,
    xdr.ScVal.scvVec([sym('ContextRuleData'), xdr.ScVal.scvU32(id)]),
    'persistent'
  )
}

export function signerKey(account: string, id: number): string {
  return contractDataKey(
    account,
    xdr.ScVal.scvVec([sym('SignerData'), xdr.ScVal.scvU32(id)]),
    'persistent'
  )
}

export function policyKey(account: string, id: number): string {
  return contractDataKey(
    account,
    xdr.ScVal.scvVec([sym('PolicyData'), xdr.ScVal.scvU32(id)]),
    'persistent'
  )
}

function entryScVal(entryB64: string): xdr.ScVal {
  const data = xdr.LedgerEntryData.fromXDR(entryB64, 'base64') as unknown as {
    value?: { val: xdr.ScVal }
    contractData?: { val: xdr.ScVal }
  }
  return (data.value ?? data.contractData)!.val
}

function toHex(bytes: unknown): string {
  if (ArrayBuffer.isView(bytes)) {
    const view = new Uint8Array(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength
    )
    return Array.from(view, (b) => b.toString(16).padStart(2, '0')).join('')
  }
  if (Array.isArray(bytes)) {
    return bytes.map((b) => Number(b).toString(16).padStart(2, '0')).join('')
  }
  if (bytes && typeof bytes === 'object' && 'value' in bytes) {
    return toHex((bytes as { value: unknown }).value)
  }
  return ''
}

function parseInstance(entryB64: string): {
  wasm: string
  next: number
  count: number
} {
  const val = entryScVal(entryB64) as unknown as {
    value: {
      executable: {
        type: string
        value?: unknown
        wasmHash?: unknown
      }
      storage?: {
        key: { type: string; value?: { type: string }[] }
        val: xdr.ScVal
      }[]
    }
  }
  const inst = val.value
  const exec = inst.executable
  const wasm =
    exec.type === 'contractExecutableWasm'
      ? toHex(exec.value ?? exec.wasmHash)
      : exec.type
  const storage = inst.storage ?? []
  const readNum = (name: string): number => {
    for (const item of storage) {
      if (item.key.type !== 'scvVec') continue
      const vec = item.key.value ?? []
      if (
        vec.length === 1 &&
        vec[0]?.type === 'scvSymbol' &&
        String(scValToNative(vec[0] as unknown as xdr.ScVal)) === name
      ) {
        return Number(scValToNative(item.val))
      }
    }
    return 0
  }
  return {
    wasm,
    next: readNum('NextId'),
    count: readNum('Count'),
  }
}

type RawRule = {
  id: number
  type: string
  of: string[]
  name: string
  validUntil: number | null
  signerIds: number[]
  policyIds: number[]
}

function formatContextArg(arg: unknown): string {
  if (ArrayBuffer.isView(arg)) return toHex(arg)
  if (typeof arg === 'string') return arg
  if (
    typeof arg === 'number' ||
    typeof arg === 'bigint' ||
    typeof arg === 'boolean'
  ) {
    return String(arg)
  }
  if (Array.isArray(arg)) return toHex(arg)
  return String(arg ?? '')
}

function parseRule(id: number, entryB64: string): RawRule {
  const v = scValToNative(entryScVal(entryB64)) as {
    context_type: unknown[]
    name: unknown
    valid_until?: number | null
    signer_ids: number[]
    policy_ids: number[]
  }
  const [type, ...rawOf] = Array.isArray(v.context_type)
    ? v.context_type
    : [String(v.context_type)]
  return {
    id,
    type: String(type),
    of: rawOf.map(formatContextArg),
    name: ArrayBuffer.isView(v.name) ? toHex(v.name) : String(v.name ?? ''),
    validUntil:
      v.valid_until === undefined || v.valid_until === null
        ? null
        : Number(v.valid_until),
    signerIds: [...(v.signer_ids ?? [])].map(Number),
    policyIds: [...(v.policy_ids ?? [])].map(Number),
  }
}

function parseSignerEntry(entryB64: string): AccountSigner {
  const native = scValToNative(entryScVal(entryB64)) as
    | { signer?: unknown }
    | unknown[]
  const signer =
    native && typeof native === 'object' && 'signer' in native
      ? native.signer
      : native
  if (Array.isArray(signer)) {
    if (signer[0] === 'External' && signer.length === 3) {
      return {
        kind: 'External',
        verifier: String(signer[1]),
        keyHex: toHex(signer[2]),
      }
    }
    if (signer[0] === 'Delegated' && signer.length === 2) {
      return {
        kind: 'Delegated',
        address: String(signer[1]),
      }
    }
  }
  return { kind: 'Unknown' }
}

function parsePolicyEntry(entryB64: string): string {
  const native = scValToNative(entryScVal(entryB64)) as
    | { policy?: unknown }
    | string
  if (native && typeof native === 'object' && 'policy' in native) {
    return String(native.policy)
  }
  return String(native)
}

/**
 * Reads every active rule of one passkey account together with every
 * referenced signer and policy entry, verifying consistency across pages.
 */
export async function readRules(
  ask: AskLedgerEntries,
  account: string,
  {
    page = DEFAULT_RULES_PAGE_SIZE,
    most = DEFAULT_RULES_SCAN_LIMIT,
    tries = DEFAULT_RULES_READ_TRIES,
  } = {}
): Promise<RulesReading> {
  if (page < 2) throw new Error('page must be at least 2')
  const own = instanceKey(account)
  for (let attempt = 0; attempt < tries; attempt++) {
    const rawRules = new Map<number, RawRule>()
    const takeRules = (
      answer: LedgerEntriesAnswer,
      from: number,
      to: number
    ) => {
      const byKey = new Map(answer.entries.map((e) => [e.key, e.xdr]))
      for (let id = from; id < to; id++) {
        const x = byKey.get(ruleKey(account, id))
        if (x) rawRules.set(id, parseRule(id, x))
      }
      return byKey.get(own)
    }
    const ruleIds = (from: number, to: number) =>
      Array.from({ length: Math.max(0, to - from) }, (_, i) =>
        ruleKey(account, from + i)
      )
    const first = await ask([own, ...ruleIds(0, page - 1)])
    const headXdr = takeRules(first, 0, page - 1)
    if (!headXdr) return { state: 'no-account' }
    const head = parseInstance(headXdr)
    if (head.next > most) return { state: 'too-many', next: head.next }

    // Always keep the first page's ledger: a rule read on page 1 may have its
    // `valid_until` extended before later pages finish without changing
    // NextId/Count/wasm, so returning a later page's ledger could falsely
    // classify a living rule as ended.
    const ledger = first.latestLedger
    let moved = false
    for (let from = page - 1; from < head.next && !moved; from += page - 1) {
      const to = Math.min(from + page - 1, head.next)
      const more = await ask([own, ...ruleIds(from, to)])
      const again = takeRules(more, from, to)
      const now = again ? parseInstance(again) : null
      moved =
        !now ||
        now.next !== head.next ||
        now.count !== head.count ||
        now.wasm !== head.wasm
    }
    if (moved) continue

    const sortedRaw = [...rawRules.values()].sort((a, b) => a.id - b.id)
    if (sortedRaw.length !== head.count) {
      return {
        state: 'incomplete',
        ledger,
        next: head.next,
        count: head.count,
        found: sortedRaw.map((r) => r.id),
        missingSigners: [],
        missingPolicies: [],
      }
    }

    // Resolve every referenced SignerData(sid) and PolicyData(pid) entry in
    // bounded batches, checking the instance on every batch so a concurrent
    // rule mutation triggers a clean retry.
    const uniqueSigners = [
      ...new Set(sortedRaw.flatMap((r) => r.signerIds)),
    ].sort((a, b) => a - b)
    const uniquePolicies = [
      ...new Set(sortedRaw.flatMap((r) => r.policyIds)),
    ].sort((a, b) => a - b)

    const lookups: { kind: 'signer' | 'policy'; id: number; key: string }[] = [
      ...uniqueSigners.map((id) => ({
        kind: 'signer' as const,
        id,
        key: signerKey(account, id),
      })),
      ...uniquePolicies.map((id) => ({
        kind: 'policy' as const,
        id,
        key: policyKey(account, id),
      })),
    ]
    const signersById = new Map<number, AccountSigner>()
    const policiesById = new Map<number, string>()

    for (let i = 0; i < lookups.length && !moved; i += page - 1) {
      const chunk = lookups.slice(i, i + page - 1)
      const answer = await ask([own, ...chunk.map((c) => c.key)])
      const byKey = new Map(answer.entries.map((e) => [e.key, e.xdr]))
      const again = byKey.get(own)
      const now = again ? parseInstance(again) : null
      if (
        !now ||
        now.next !== head.next ||
        now.count !== head.count ||
        now.wasm !== head.wasm
      ) {
        moved = true
        break
      }
      for (const item of chunk) {
        const x = byKey.get(item.key)
        if (!x) continue
        if (item.kind === 'signer')
          signersById.set(item.id, parseSignerEntry(x))
        else policiesById.set(item.id, parsePolicyEntry(x))
      }
    }
    if (moved) continue

    const missingSigners = uniqueSigners.filter((id) => !signersById.has(id))
    const missingPolicies = uniquePolicies.filter((id) => !policiesById.has(id))
    if (missingSigners.length > 0 || missingPolicies.length > 0) {
      return {
        state: 'incomplete',
        ledger,
        next: head.next,
        count: head.count,
        found: sortedRaw.map((r) => r.id),
        missingSigners,
        missingPolicies,
      }
    }

    const rules: ResolvedRule[] = sortedRaw.map((r) => ({
      ...r,
      signers: r.signerIds.map((id) => signersById.get(id)!),
      policies: r.policyIds.map((id) => policiesById.get(id)!),
    }))
    return {
      state: 'complete',
      ledger,
      next: head.next,
      count: head.count,
      wasm: head.wasm,
      rules,
    }
  }
  return { state: 'moved' }
}

// ----- Safe-rule & active-rule classification -----

export type KnownSigner = {
  credentialId: string
  /** 65-byte uncompressed P-256 public key hex (`04…`). */
  publicKeyRaw: string
}

export type HealthyRule = {
  rule: ResolvedRule
  credentialId: string
  publicKeyRaw: string
  signerKeyHex: string
}

export type RulesClassification = {
  wasmMatches: boolean
  /** Our healthy single-signer `Default` rules matching known active signers. */
  healthy: HealthyRule[]
  /** Already-ended rules (`validUntil !== null && validUntil < reading.ledger`). */
  ended: ResolvedRule[]
  /**
   * Every other active rule (multi-signer, policy-only, `CallContract(W)` or
   * any non-`Default` rule, unknown `Default` signer, or finite expiry still
   * `>= reading.ledger`). Blocks `backup_add` and recovery completion.
   */
  unknownActive: ResolvedRule[]
}

/** `pubkey65 || base64urlDecode(credentialId)` as lower-case hex. */
export function signerKeyHexFor(
  publicKeyRaw: string,
  credentialId: string
): string | null {
  const pub = publicKeyRaw.toLowerCase()
  if (!/^04[0-9a-f]{128}$/.test(pub)) return null
  if (!/^[A-Za-z0-9_-]+$/.test(credentialId) || credentialId.length % 4 === 1)
    return null
  const b64 =
    credentialId.replace(/-/g, '+').replace(/_/g, '/') +
    '==='.slice((credentialId.length + 3) % 4)
  const credBytes = Buffer.from(b64, 'base64')
  if (credBytes.length < 16 || credBytes.length > 191) return null
  return pub + credBytes.toString('hex')
}

export function classifyRules(
  reading: Extract<RulesReading, { state: 'complete' }>,
  opts: {
    expectedWasmHash: string
    verifierContractId: string
    knownSigners: readonly KnownSigner[]
  }
): RulesClassification {
  const wasmMatches =
    reading.wasm.toLowerCase() === opts.expectedWasmHash.toLowerCase()
  const knownByKeyHex = new Map<string, KnownSigner>()
  for (const s of opts.knownSigners) {
    const keyHex = signerKeyHexFor(s.publicKeyRaw, s.credentialId)
    if (keyHex) knownByKeyHex.set(keyHex, s)
  }
  const healthy: HealthyRule[] = []
  const ended: ResolvedRule[] = []
  const unknownActive: ResolvedRule[] = []

  for (const rule of reading.rules) {
    // Strictly `< reading.ledger`: by source a rule is still valid AT validUntil.
    if (rule.validUntil !== null && rule.validUntil < reading.ledger) {
      ended.push(rule)
      continue
    }
    const isHealthyShape =
      rule.type === 'Default' &&
      rule.validUntil === null &&
      rule.policies.length === 0 &&
      rule.signers.length === 1 &&
      rule.signers[0]?.kind === 'External' &&
      rule.signers[0].verifier === opts.verifierContractId
    if (isHealthyShape && rule.signers[0]?.kind === 'External') {
      const keyHex = rule.signers[0].keyHex.toLowerCase()
      const known = knownByKeyHex.get(keyHex)
      if (known) {
        healthy.push({
          rule,
          credentialId: known.credentialId,
          publicKeyRaw: known.publicKeyRaw.toLowerCase(),
          signerKeyHex: keyHex,
        })
        continue
      }
    }
    unknownActive.push(rule)
  }

  return { wasmMatches, healthy, ended, unknownActive }
}

/**
 * Distinct 65-byte P-256 public keys across healthy active rules (lowercase
 * 130-hex strings). Two rules sharing the same 65-byte public key — even under
 * different credential IDs — count as one key, never two.
 */
export function distinctHealthyPublicKeys(
  classification: RulesClassification
): Set<string> {
  const pubs = new Set<string>()
  for (const h of classification.healthy) {
    const pub = h.signerKeyHex.slice(0, 130).toLowerCase()
    if (pub.length === 130) pubs.add(pub)
  }
  return pubs
}

/**
 * End condition for completing a single-survivor recovery & reopening intake:
 * - Complete reading (`found === Count`, all signers/policies present),
 * - Contract wasm matches the account's expected code hash,
 * - `NextId` did not move since the expected snapshot (when provided),
 * - Zero active unknown/untrusted rules,
 * - Exactly one healthy active rule, belonging to `survivorCredentialId`
 *   (every other rule in `reading.rules` is already ended with `validUntil < ledger`).
 */
export function onlySurvivorRemains(
  reading: RulesReading,
  classification: RulesClassification | null,
  survivorCredentialId: string,
  expectedNextId?: number
): boolean {
  if (reading.state !== 'complete' || !classification) return false
  if (!classification.wasmMatches) return false
  if (expectedNextId !== undefined && reading.next !== expectedNextId)
    return false
  if (classification.unknownActive.length !== 0) return false
  if (classification.healthy.length !== 1) return false
  return classification.healthy[0]!.credentialId === survivorCredentialId
}

/**
 * End condition for any recovery with a fixed target rule list:
 * - Complete reading whose wasm matches the account's own code hash,
 * - Zero unknown active rules remain,
 * - Every rule id in `targetRuleIds` is gone or already ended
 *   (`validUntil !== null && validUntil < reading.ledger`),
 * - At least one known healthy active rule remains (including
 *   `approverCredentialId` when provided), leaving untouched known keys active.
 */
export function recoveryTargetsCleared(
  reading: RulesReading,
  classification: RulesClassification | null,
  opts: {
    targetRuleIds: readonly number[]
    approverCredentialId?: string
    expectedNextId?: number
  }
): boolean {
  if (reading.state !== 'complete' || !classification) return false
  if (!classification.wasmMatches) return false
  if (
    opts.expectedNextId !== undefined &&
    reading.next !== opts.expectedNextId
  ) {
    return false
  }
  if (classification.unknownActive.length !== 0) return false
  if (classification.healthy.length === 0) return false
  if (
    opts.approverCredentialId !== undefined &&
    !classification.healthy.some(
      (h) => h.credentialId === opts.approverCredentialId
    )
  ) {
    return false
  }
  const activeIds = new Set(
    reading.rules
      .filter((r) => r.validUntil === null || r.validUntil >= reading.ledger)
      .map((r) => r.id)
  )
  for (const id of opts.targetRuleIds) {
    if (activeIds.has(id)) return false
  }
  return true
}

/**
 * Strict condition for reporting that only the staying passkey can move money:
 * complete reading in the same answer, matching wasm hash, at least one active
 * rule, and EVERY rule that has not ended (`validUntil === null || validUntil
 * >= reading.ledger`) has zero policies and exactly one signer which is
 * `External` with our verifier contract and the staying 65-byte public key.
 */
export function onlyStayingKeyCanAct(
  reading: RulesReading,
  opts: {
    expectedWasmHash: string
    verifierContractId: string
    stayingPublicKeyRaw: string
  }
): boolean {
  if (reading.state !== 'complete') return false
  if (reading.wasm.toLowerCase() !== opts.expectedWasmHash.toLowerCase()) {
    return false
  }
  const wanted = opts.stayingPublicKeyRaw.toLowerCase().slice(0, 130)
  if (!/^[0-9a-f]{130}$/.test(wanted)) return false
  const active = reading.rules.filter(
    (r) => r.validUntil === null || r.validUntil >= reading.ledger
  )
  if (active.length === 0) return false
  return active.every(
    (r) =>
      r.policies.length === 0 &&
      r.signers.length === 1 &&
      r.signers[0]?.kind === 'External' &&
      r.signers[0].verifier === opts.verifierContractId &&
      r.signers[0].keyHex.slice(0, 130).toLowerCase() === wanted
  )
}
