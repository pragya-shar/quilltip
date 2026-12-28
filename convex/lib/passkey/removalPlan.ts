/**
 * Pure removal planning, public-key identity matching, ordering policy, and
 * per-rule recovery reserve calculation for backup passkeys.
 *
 * Enforces one required three-form reason (`lost`, `stray`, `replace`) with no
 * boolean flags, identifies every key by its 65-byte P-256 public key (first
 * 65 bytes of External signer key bytes, never by credential ID alone), shares
 * a single surviving-key usability check across all three forms, and builds
 * the ordered removal list for all three forms at both prepare and claim:
 *
 * - `lost` (`{ kind: 'lost', lostCredentialId }`): names a passkey known to
 *   this account (active or already removed earlier in this recovery), never
 *   the signing public key. Every active rule carrying that 65-byte public key
 *   comes first by ascending rule id, then unknown active rules and extra
 *   duplicate healthy rules by ascending rule id. Unproven survivor may sign.
 * - `stray` (`{ kind: 'stray' }`): no key is lost. Target is an unknown active
 *   rule or a duplicate healthy rule of a public key that keeps another
 *   healthy rule. Every active known public key keeps at least one healthy
 *   rule. Signing key must be proven. List is the target rule plus all unknown
 *   active rules.
 * - `replace` (`{ kind: 'replace', replaceCredentialId }`): voluntary removal
 *   of another known key (never the signing public key). Signing key must be
 *   proven. List is every active rule carrying that 65-byte public key first
 *   by ascending rule id, then unknown active rules by ascending rule id.
 */
import { v } from 'convex/values'
import {
  BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE,
  BACKUP_RECOVERY_MAX_FEE_STROOPS,
  backupError,
} from './backupSponsor'
import {
  classifyRules,
  distinctHealthyPublicKeys,
  onlyStayingKeyCanAct,
  type ResolvedRule,
  type RulesClassification,
  type RulesReading,
} from './rules'

/**
 * Per-rule recovery reserve/cap amounts:
 * - First removal in a recovery: 1.0 test XLM (`BACKUP_RECOVERY_MAX_FEE_STROOPS`).
 * - Each subsequent ordinary rule (no policy): 0.05 test XLM (`500_000` stroops).
 * - Any rule with a policy attached (may require `backup_expire`): 1.0 test XLM.
 */
export const BACKUP_RECOVERY_LATER_RESERVE_STROOPS = BigInt(500_000)

export type RemovalReason =
  | { kind: 'lost'; lostCredentialId: string }
  | { kind: 'stray' }
  | { kind: 'replace'; replaceCredentialId: string }

export const removalReasonValidator = v.union(
  v.object({
    kind: v.literal('lost'),
    lostCredentialId: v.string(),
  }),
  v.object({
    kind: v.literal('stray'),
  }),
  v.object({
    kind: v.literal('replace'),
    replaceCredentialId: v.string(),
  })
)

export type KnownAccountKey = {
  credentialId: string
  publicKeyRaw: string
  /** Active in Quilltip right now (not quarantined or retired). */
  active: boolean
  /** True when proven usable or original listed key (not `added_unproven`). */
  proven: boolean
  /** Stored rule id preferred when duplicate rules hold this key. */
  preferredRuleId?: number
  /** True when removed earlier in the same in-progress recovery. */
  removedInCurrentRecovery?: boolean
}

export type RemovalPlanInput = {
  reason: RemovalReason
  opKind: 'backup_remove' | 'backup_expire'
  reading: RulesReading
  expectedWasmHash: string
  verifierContractId: string
  accountKeys: readonly KnownAccountKey[]
  approverCredentialId: string
  /** Fixed rule id chosen at prepare; must match at submit claim. */
  approverRuleId?: number
  targetRuleId: number
  /**
   * Fixed target rule-id list captured at the first claim of an ongoing
   * recovery so no rule added afterward can use pre-reserved recovery caps.
   */
  fixedRecoveryTargets?: readonly number[]
  /**
   * Rule id targeted by an open in-flight removal during a take-over: the
   * staying passkey must not sign with this rule, and the new list must not
   * target it first (it stays in the list if still active after booking).
   */
  excludedApproverRuleId?: number
  excludedFirstTargetRuleId?: number
  /**
   * Target end ledger that a `backup_expire` call would set at this reading.
   * Policy-protected rules whose own `validUntil` is already at or before this
   * ledger cannot be expired safely and move behind actionable rules so they
   * never block remaining removals or "lost passkey first".
   */
  expireAtLedger?: number
}

export type RemovalPlanResult = {
  complete: Extract<RulesReading, { state: 'complete' }>
  classification: RulesClassification
  approverRule: ResolvedRule
  targetRule: ResolvedRule
  /** Ordered rule ids to clear for this removal/recovery. */
  orderedTargetRuleIds: number[]
  /** Known credential to quarantine on claim, if any (never the approver). */
  quarantineCredentialId?: string
  /** Known credential to retire once zero active rules hold its public key. */
  targetCredentialId?: string
}

function normalizePubKey65(hex: string): string | null {
  const lower = hex.toLowerCase()
  if (lower.length < 130) return null
  const prefix = lower.slice(0, 130)
  return /^[0-9a-f]{130}$/.test(prefix) ? prefix : null
}

function samePublicKey(a: string, b: string): boolean {
  const pa = normalizePubKey65(a)
  const pb = normalizePubKey65(b)
  return pa !== null && pb !== null && pa === pb
}

function isRuleActive(rule: ResolvedRule, ledger: number): boolean {
  return rule.validUntil === null || rule.validUntil >= ledger
}

function ruleEndsBeforeOurExpiry(
  rule: ResolvedRule,
  expireAtLedger: number | undefined
): boolean {
  return (
    expireAtLedger !== undefined &&
    rule.policies.length > 0 &&
    rule.validUntil !== null &&
    rule.validUntil <= expireAtLedger
  )
}

function ruleHoldsPublicKey(rule: ResolvedRule, publicKeyRaw: string): boolean {
  const wantedPub = normalizePubKey65(publicKeyRaw)
  if (!wantedPub) return false
  return rule.signers.some(
    (s) =>
      s.kind === 'External' &&
      s.keyHex.length >= 130 &&
      s.keyHex.slice(0, 130).toLowerCase() === wantedPub
  )
}

function uniqueSortedAsc(ids: readonly number[]): number[] {
  return [...new Set(ids)].sort((a, b) => a - b)
}

/**
 * Finds extra duplicate healthy rules grouped by 65-byte public key: whenever
 * a public key holds more than one healthy rule (even under different
 * credential IDs), keeps the approver's chosen rule (for the approver's public
 * key) or the preferred / lowest-id rule, and lists the extras.
 */
function extraDuplicateHealthyRuleIds(
  classification: RulesClassification,
  approverPubKey: string,
  approverRuleId: number,
  preferredByPub: ReadonlyMap<string, number | undefined>
): number[] {
  const byPub = new Map<string, number[]>()
  for (const h of classification.healthy) {
    const pub = normalizePubKey65(h.signerKeyHex)
    if (!pub) continue
    const list = byPub.get(pub) ?? []
    list.push(h.rule.id)
    byPub.set(pub, list)
  }
  const extras: number[] = []
  for (const [pub, ruleIds] of byPub) {
    if (ruleIds.length <= 1) continue
    const sorted = [...ruleIds].sort((a, b) => a - b)
    const preferred =
      pub === approverPubKey ? approverRuleId : preferredByPub.get(pub)
    const kept =
      preferred !== undefined && sorted.includes(preferred)
        ? preferred
        : sorted[0]!
    for (const id of sorted) {
      if (id !== kept) extras.push(id)
    }
  }
  return extras.sort((a, b) => a - b)
}

/**
 * Shared surviving-key usability check across all three removal reasons
 * (`lost`, `stray`, `replace`).
 */
export function assertSurvivingApproverUsable(input: {
  reason: RemovalReason
  opKind: 'backup_remove' | 'backup_expire'
  reading: RulesReading
  expectedWasmHash: string
  verifierContractId: string
  accountKeys: readonly KnownAccountKey[]
  approverCredentialId: string
  approverRuleId?: number
  targetRuleId: number
  fixedRecoveryTargets?: readonly number[]
  excludedApproverRuleId?: number
}): {
  complete: Extract<RulesReading, { state: 'complete' }>
  classification: RulesClassification
  approverKey: KnownAccountKey
  approverPubKey: string
  approverRule: ResolvedRule
  targetRule: ResolvedRule
} {
  if (input.reading.state === 'too-many') {
    backupError(
      'RULES_SCAN_LIMIT',
      'This account has more rules on the network than Quilltip can check safely.'
    )
  }
  if (input.reading.state !== 'complete') {
    backupError(
      'RULES_INCOMPLETE_OR_ARCHIVED',
      'Could not read every rule of this account on the network.'
    )
  }

  const activeKeys = input.accountKeys.filter((k) => k.active)
  const approverKey = activeKeys.find(
    (k) => k.credentialId === input.approverCredentialId
  )
  if (!approverKey) {
    backupError('APPROVER_RULE_UNHEALTHY', 'Signing passkey is not active.')
  }
  const approverPubKey = normalizePubKey65(approverKey.publicKeyRaw)
  if (!approverPubKey) {
    backupError(
      'APPROVER_RULE_UNHEALTHY',
      'Signing passkey public key is invalid.'
    )
  }

  // Voluntary replacement and stray cleanup require a proven signing key;
  // lost-device recovery allows an unproven survivor because on-chain
  // `__check_auth` proves it before removing the lost key.
  if (input.reason.kind !== 'lost' && !approverKey.proven) {
    backupError(
      'BACKUP_SURVIVOR_UNPROVEN',
      'Use your new passkey to sign in and prove it works before making this change.'
    )
  }

  const classification = classifyRules(input.reading, {
    expectedWasmHash: input.expectedWasmHash,
    verifierContractId: input.verifierContractId,
    knownSigners: activeKeys.map((k) => ({
      credentialId: k.credentialId,
      publicKeyRaw: k.publicKeyRaw,
    })),
  })
  if (!classification.wasmMatches) {
    backupError(
      'ACCOUNT_WASM_MISMATCH',
      'Account contract code does not match the pinned smart account.'
    )
  }

  const approverMatches = classification.healthy.filter(
    (h) => h.credentialId === input.approverCredentialId
  )
  const fixedTargetSet = input.fixedRecoveryTargets
    ? new Set(input.fixedRecoveryTargets)
    : null
  const approverPool = approverMatches.filter(
    (h) =>
      (fixedTargetSet === null || !fixedTargetSet.has(h.rule.id)) &&
      h.rule.id !== input.excludedApproverRuleId
  )
  const approverHealthy =
    input.approverRuleId !== undefined
      ? approverPool.find((h) => h.rule.id === input.approverRuleId)
      : (approverPool.find((h) => h.rule.id === approverKey.preferredRuleId) ??
        approverPool[0])
  if (!approverHealthy) {
    backupError(
      'APPROVER_RULE_UNHEALTHY',
      'The signing passkey rule is missing or has been modified on chain.'
    )
  }
  if (approverHealthy.rule.id === input.targetRuleId) {
    backupError(
      'LAST_SIGNER_GUARD',
      'A passkey cannot remove or expire its own rule.'
    )
  }

  const targetRule = input.reading.rules.find(
    (r) => r.id === input.targetRuleId
  )
  if (!targetRule) {
    backupError('TARGET_RULE_NOT_FOUND', 'That rule is already gone on chain.')
  }
  if (!isRuleActive(targetRule, input.reading.ledger)) {
    backupError(
      'TARGET_RULE_ALREADY_ENDED',
      'That rule has already ended on chain.'
    )
  }
  if (input.opKind === 'backup_expire' && targetRule.policies.length === 0) {
    backupError(
      'BACKUP_EXPIRE_REQUIRES_POLICY',
      'Only a rule blocked by a policy may use expiry fallback; remove ordinary rules directly.'
    )
  }

  const remainingHealthy = classification.healthy.filter(
    (h) => h.rule.id !== input.targetRuleId
  )
  if (
    remainingHealthy.length < 1 ||
    !remainingHealthy.some((h) => h.rule.id === approverHealthy.rule.id)
  ) {
    backupError(
      'LAST_SIGNER_GUARD',
      'Cannot remove the last usable passkey on this account.'
    )
  }

  return {
    complete: input.reading,
    classification,
    approverKey,
    approverPubKey,
    approverRule: approverHealthy.rule,
    targetRule,
  }
}

/**
 * Validates the removal reason, enforces public-key identity and strict
 * named-key-first ordering, and builds the ordered removal list for all three
 * reasons (`lost`, `stray`, `replace`).
 */
export function planBackupRemoval(input: RemovalPlanInput): RemovalPlanResult {
  const base = assertSurvivingApproverUsable(input)
  const { complete, classification, approverPubKey, approverRule, targetRule } =
    base

  if (
    input.opKind === 'backup_expire' &&
    input.expireAtLedger !== undefined &&
    targetRule.validUntil !== null &&
    targetRule.validUntil <= input.expireAtLedger
  ) {
    backupError(
      'BACKUP_RULE_ENDING_SOON',
      'That rule ends by itself in a few minutes. Try again then.'
    )
  }

  if (
    input.fixedRecoveryTargets !== undefined &&
    !input.fixedRecoveryTargets.includes(input.targetRuleId)
  ) {
    backupError(
      'BACKUP_RULE_NOT_IN_RECOVERY_LIST',
      'That rule is not in the fixed target list for the recovery in progress.'
    )
  }

  const ruleById = new Map(complete.rules.map((r) => [r.id, r]))
  const isEndingSoon = (id: number) => {
    const r = ruleById.get(id)
    return r !== undefined && ruleEndsBeforeOurExpiry(r, input.expireAtLedger)
  }

  const preferredByPub = new Map<string, number | undefined>()
  for (const k of input.accountKeys) {
    const pub = normalizePubKey65(k.publicKeyRaw)
    if (pub && !preferredByPub.has(pub)) {
      preferredByPub.set(pub, k.preferredRuleId)
    }
  }
  const fixedSet =
    input.fixedRecoveryTargets !== undefined
      ? new Set(input.fixedRecoveryTargets)
      : null
  const inScope = (ruleId: number) => fixedSet === null || fixedSet.has(ruleId)

  if (input.reason.kind === 'lost' || input.reason.kind === 'replace') {
    const isLost = input.reason.kind === 'lost'
    const namedCredentialId =
      input.reason.kind === 'lost'
        ? input.reason.lostCredentialId
        : input.reason.replaceCredentialId
    const namedKey = input.accountKeys.find((k) => {
      if (k.credentialId !== namedCredentialId) return false
      if (k.active || k.removedInCurrentRecovery === true) return true
      // A stored key retired by drift whose 65-byte public key is still active
      // on chain (e.g. re-added under another credential ID before removing
      // rule 0) can still be named so an unproven survivor is never stranded.
      return complete.rules.some(
        (r) =>
          r.id !== approverRule.id &&
          isRuleActive(r, complete.ledger) &&
          ruleHoldsPublicKey(r, k.publicKeyRaw)
      )
    })
    if (!namedKey) {
      backupError(
        isLost
          ? 'BACKUP_UNKNOWN_LOST_KEY'
          : 'BACKUP_REPLACE_REQUIRES_KNOWN_KEY',
        isLost
          ? 'Lost passkey is not recognized for this account.'
          : 'Replaced passkey is not recognized for this account.'
      )
    }
    if (samePublicKey(namedKey.publicKeyRaw, approverPubKey)) {
      backupError(
        'LAST_SIGNER_GUARD',
        isLost
          ? 'The signing passkey cannot be named as the lost passkey.'
          : 'A passkey cannot replace itself; remove a duplicate rule as stray.'
      )
    }
    if (!normalizePubKey65(namedKey.publicKeyRaw)) {
      backupError(
        isLost
          ? 'BACKUP_UNKNOWN_LOST_KEY'
          : 'BACKUP_REPLACE_REQUIRES_KNOWN_KEY',
        'Passkey public key bytes are invalid.'
      )
    }

    // Match the named passkey by its 65-byte P-256 public key (first 65 bytes
    // of External signer key bytes, never credential ID alone) across every
    // active rule regardless of rule type, end date, policy, or extra signers.
    const namedRuleIds = uniqueSortedAsc(
      complete.rules
        .filter(
          (r) =>
            r.id !== approverRule.id &&
            isRuleActive(r, complete.ledger) &&
            inScope(r.id) &&
            ruleHoldsPublicKey(r, namedKey.publicKeyRaw)
        )
        .map((r) => r.id)
    )
    const namedRuleIdSet = new Set(namedRuleIds)

    const unknownIds = classification.unknownActive
      .map((r) => r.id)
      .filter((id) => !namedRuleIdSet.has(id) && inScope(id))
    const dupIds = isLost
      ? extraDuplicateHealthyRuleIds(
          classification,
          approverPubKey,
          approverRule.id,
          preferredByPub
        ).filter((id) => !namedRuleIdSet.has(id) && inScope(id))
      : []
    const afterNamedIds = uniqueSortedAsc([...unknownIds, ...dupIds])

    const orderedNamedIds = namedRuleIds.filter((id) => !isEndingSoon(id))
    const endingSoonNamedIds = namedRuleIds.filter((id) => isEndingSoon(id))
    const orderedAfterIds = afterNamedIds.filter((id) => !isEndingSoon(id))
    const endingSoonAfterIds = afterNamedIds.filter((id) => isEndingSoon(id))
    const excludedFirst = input.excludedFirstTargetRuleId
    if (excludedFirst !== undefined) {
      if (input.targetRuleId === excludedFirst) {
        backupError(
          'BACKUP_TARGET_IN_FLIGHT',
          'That rule already has a removal in flight; remove the next rule first.'
        )
      }
      if (orderedNamedIds.length > 0 && orderedNamedIds[0] === excludedFirst) {
        if (orderedNamedIds.length === 1) {
          backupError(
            'BACKUP_TARGET_IN_FLIGHT',
            'That rule already has a removal in flight; wait for it to settle first.'
          )
        }
        orderedNamedIds.splice(0, 1)
        orderedNamedIds.splice(1, 0, excludedFirst)
      } else if (
        orderedNamedIds.length === 0 &&
        orderedAfterIds.length > 0 &&
        orderedAfterIds[0] === excludedFirst
      ) {
        if (orderedAfterIds.length === 1) {
          backupError(
            'BACKUP_TARGET_IN_FLIGHT',
            'That rule already has a removal in flight; wait for it to settle first.'
          )
        }
        orderedAfterIds.splice(0, 1)
        orderedAfterIds.splice(1, 0, excludedFirst)
      }
    }

    const orderedTargetRuleIds = [
      ...orderedNamedIds,
      ...orderedAfterIds,
      ...endingSoonNamedIds,
      ...endingSoonAfterIds,
    ]
    if (orderedTargetRuleIds.length === 0) {
      backupError(
        'BACKUP_NOTHING_TO_REMOVE',
        'No remaining target or unknown rules need removal.'
      )
    }
    const actionableNamedSet = new Set(orderedNamedIds)
    if (
      orderedNamedIds.length > 0 &&
      !actionableNamedSet.has(input.targetRuleId)
    ) {
      backupError(
        isLost ? 'BACKUP_LOST_KEY_FIRST' : 'BACKUP_REMOVAL_OUT_OF_ORDER',
        isLost
          ? 'Remove every active rule of the lost passkey before removing other rules.'
          : 'Remove every active rule of the replaced passkey before removing other rules.'
      )
    }
    if (input.targetRuleId !== orderedTargetRuleIds[0]) {
      backupError(
        'BACKUP_REMOVAL_OUT_OF_ORDER',
        'Remove the next rule in recovery order first.'
      )
    }

    const targetIsNamedRule = namedRuleIdSet.has(input.targetRuleId)
    return {
      complete,
      classification,
      approverRule,
      targetRule,
      orderedTargetRuleIds,
      ...(namedKey.active ? { quarantineCredentialId: namedCredentialId } : {}),
      ...(targetIsNamedRule ? { targetCredentialId: namedCredentialId } : {}),
    }
  }

  // `stray`: no key is lost. Target is an unknown active rule or a duplicate
  // healthy rule of a 65-byte public key that keeps another healthy rule.
  const targetIsUnknown = classification.unknownActive.some(
    (r) => r.id === input.targetRuleId
  )
  const targetHealthy = classification.healthy.find(
    (h) => h.rule.id === input.targetRuleId
  )
  const targetPub = targetHealthy
    ? normalizePubKey65(targetHealthy.signerKeyHex)
    : null
  const targetIsDuplicateHealthy =
    targetHealthy !== undefined &&
    targetPub !== null &&
    classification.healthy.some(
      (h) =>
        h.rule.id !== input.targetRuleId &&
        normalizePubKey65(h.signerKeyHex) === targetPub
    )
  if (!targetIsUnknown && !targetIsDuplicateHealthy) {
    backupError(
      'BACKUP_TARGET_IS_KNOWN_KEY',
      'Every known passkey must stay when removing a stray rule.'
    )
  }

  // Every known 65-byte public key currently healthy on chain must keep at
  // least one healthy rule after this removal.
  const healthyPubsBefore = distinctHealthyPublicKeys(classification)
  const healthyPubsAfter = new Set<string>()
  for (const h of classification.healthy) {
    if (h.rule.id === input.targetRuleId) continue
    const pub = normalizePubKey65(h.signerKeyHex)
    if (pub) healthyPubsAfter.add(pub)
  }
  for (const pub of healthyPubsBefore) {
    if (!healthyPubsAfter.has(pub)) {
      backupError(
        'BACKUP_TARGET_IS_KNOWN_KEY',
        'Every known passkey must stay when removing a stray rule.'
      )
    }
  }

  const otherUnknownIds = uniqueSortedAsc(
    classification.unknownActive
      .map((r) => r.id)
      .filter((id) => id !== input.targetRuleId && inScope(id))
  )

  // A rule that carries a known passkey but got an end date, a policy or a
  // second signer counts as unknown. It may still be the only rule of that
  // passkey, so "no key is lost" must not take it: the person names that
  // passkey as lost or replaced instead.
  const goes = new Set([input.targetRuleId, ...otherUnknownIds])
  for (const k of input.accountKeys) {
    if (!k.active) continue
    const pub = normalizePubKey65(k.publicKeyRaw)
    if (!pub || healthyPubsAfter.has(pub)) continue
    if (
      complete.rules.some((r) => goes.has(r.id) && ruleHoldsPublicKey(r, pub))
    ) {
      backupError(
        'BACKUP_TARGET_IS_KNOWN_KEY',
        'Every known passkey must stay when removing a stray rule.'
      )
    }
  }
  const orderedOtherUnknownIds = [
    ...otherUnknownIds.filter((id) => !isEndingSoon(id)),
    ...otherUnknownIds.filter((id) => isEndingSoon(id)),
  ]
  return {
    complete,
    classification,
    approverRule,
    targetRule,
    orderedTargetRuleIds: [input.targetRuleId, ...orderedOtherUnknownIds],
  }
}

/**
 * Per-rule recovery reserve and cap amount:
 * - First removal in a recovery: 1 test XLM (`10_000_000` stroops).
 * - Any rule carrying a policy (may require `backup_expire`): 1 test XLM.
 * - Each subsequent ordinary rule: 0.05 test XLM (`500_000` stroops).
 */
export function recoveryRuleReserveStroops(input: {
  isFirstInRecovery: boolean
  hasPolicy: boolean
}): bigint {
  if (input.isFirstInRecovery || input.hasPolicy) {
    return BACKUP_RECOVERY_MAX_FEE_STROOPS
  }
  return BACKUP_RECOVERY_LATER_RESERVE_STROOPS
}

export type PlannedRecoveryReserves = {
  /** Reserve (and cap) for the first rule (always fits `availablePoolStroops`). */
  firstRuleReserveStroops: bigint
  /** Per-rule reserved caps (ruleId -> stroops) for rules that fit today's pool. */
  reservedByRule: Record<number, string>
  /** Rule ids reserved on today's pool (including the first rule). */
  reservedRuleIds: number[]
  /** Rule ids that did not fit today's remaining pool and wait for the next day. */
  deferredRuleIds: number[]
  /** Total stroops reserved today across `reservedRuleIds`. */
  totalReservedStroops: bigint
}

/**
 * Computes per-rule recovery reserves at first claim so a long list never
 * blocks the first removal:
 * - The first rule must fit `availablePoolStroops` (else `BACKUP_POOL_EXHAUSTED`).
 * - Each later rule reserves 1 XLM if it has a policy or 0.05 XLM otherwise,
 *   for as many rules as fit `availablePoolStroops`; any remainder waits for
 *   the next day (`deferredRuleIds`).
 */
export function planRecoveryReserves(input: {
  orderedTargetRuleIds: readonly number[]
  rules: readonly ResolvedRule[]
  availablePoolStroops: bigint
}): PlannedRecoveryReserves {
  if (input.orderedTargetRuleIds.length === 0) {
    backupError('BACKUP_NOTHING_TO_REMOVE', 'No target rules to reserve.')
  }
  const byId = new Map(input.rules.map((r) => [r.id, r]))
  const firstId = input.orderedTargetRuleIds[0]!
  const firstRule = byId.get(firstId)
  const firstReserve = recoveryRuleReserveStroops({
    isFirstInRecovery: true,
    hasPolicy: (firstRule?.policies.length ?? 0) > 0,
  })
  if (firstReserve > input.availablePoolStroops) {
    backupError(
      'BACKUP_POOL_EXHAUSTED',
      'The daily sponsor budget for this passkey pool is reached.'
    )
  }

  const reservedByRule: Record<number, string> = {
    [firstId]: firstReserve.toString(),
  }
  const reservedRuleIds: number[] = [firstId]
  const deferredRuleIds: number[] = []
  let totalReserved = firstReserve

  for (let i = 1; i < input.orderedTargetRuleIds.length; i++) {
    const id = input.orderedTargetRuleIds[i]!
    const rule = byId.get(id)
    const need = recoveryRuleReserveStroops({
      isFirstInRecovery: false,
      hasPolicy: (rule?.policies.length ?? 0) > 0,
    })
    if (totalReserved + need <= input.availablePoolStroops) {
      reservedByRule[id] = need.toString()
      reservedRuleIds.push(id)
      totalReserved += need
    } else {
      // Order is strict: never reserve rules behind one that must wait.
      for (let j = i; j < input.orderedTargetRuleIds.length; j++) {
        deferredRuleIds.push(input.orderedTargetRuleIds[j]!)
      }
      break
    }
  }

  return {
    firstRuleReserveStroops: firstReserve,
    reservedByRule,
    reservedRuleIds,
    deferredRuleIds,
    totalReservedStroops: totalReserved,
  }
}

export type RaisedReserveDecision =
  | { kind: 'keep'; reserveStroops: bigint }
  | {
      kind: 'raise'
      releaseReservedStroops: bigint
      newReserveStroops: bigint
    }

/**
 * Decides whether a later recovery removal keeps its existing reserve (e.g.
 * 0.05 test XLM) or raises its reserve on today's pool up to 1.0 test XLM
 * when the signed-call simulation right before claim exceeds the existing
 * reserve. Refuses when > 1 test XLM, when sponsoring is off, or when today's
 * pool lacks room.
 */
export function planRaisedRecoveryReserve(input: {
  existingReserveStroops: bigint
  neededFeeStroops: bigint
  sponsorEnabled: boolean
  availableTodayPoolStroops: bigint
}): RaisedReserveDecision {
  if (input.neededFeeStroops <= BigInt(0)) {
    backupError('BACKUP_INVALID_FEE', 'Fee estimate must be positive.')
  }
  if (input.neededFeeStroops <= input.existingReserveStroops) {
    return { kind: 'keep', reserveStroops: input.existingReserveStroops }
  }
  if (input.neededFeeStroops > BACKUP_RECOVERY_MAX_FEE_STROOPS) {
    backupError('BACKUP_FEE_OVER_CAP', BACKUP_RECOVERY_FEE_OVER_CAP_MESSAGE)
  }
  if (!input.sponsorEnabled) {
    backupError(
      'SPONSOR_DISABLED',
      'Raising a recovery reserve requires sponsoring to be enabled.'
    )
  }
  if (input.neededFeeStroops > input.availableTodayPoolStroops) {
    backupError(
      'BACKUP_POOL_EXHAUSTED',
      'The daily sponsor budget for this passkey pool is reached.'
    )
  }
  return {
    kind: 'raise',
    releaseReservedStroops: input.existingReserveStroops,
    newReserveStroops: input.neededFeeStroops,
  }
}

/**
 * Notice shown before the first passkey prompt of a multi-step removal.
 * Omitted (`null`) when only one prompt is needed today.
 */
export function recoveryPromptNotice(promptsTodayCount: number): string | null {
  if (!Number.isInteger(promptsTodayCount) || promptsTodayCount <= 1) {
    return null
  }
  return `Finish all ${promptsTodayCount} steps in one go. If you stop, a later step can cost more and may have to wait.`
}

/**
 * Plain notice when a removal cannot proceed right now, chosen strictly from
 * what was read from the chain in the same answer:
 * - Above 1,000 rule numbers (`too-many`): discloses the scan limit directly.
 * - Chain did not answer (non-complete reading): discloses uncertainty.
 * - Complete reading where ONLY the staying 65-byte public key (External,
 *   our verifier, zero policies) can act: staying-key-only text.
 * - Any other active rule (another key, another signer type, or any policy,
 *   including a policy-only rule with zero signers): other-rule-left text.
 * The cost sentence is inserted before the last sentence ONLY when `waitReason`
 * is `'cost'` and the chain was read.
 */
export function waitingRemovalNotice(input: {
  reading: RulesReading | null
  expectedWasmHash: string
  verifierContractId: string
  stayingPublicKeyRaw: string
  waitReason: 'cost' | 'pool' | 'sponsor_off' | 'stopped' | 'other'
}): string {
  if (input.reading?.state === 'too-many') {
    return 'Quilltip cannot check every rule on this account because it has more than 1,000 rule numbers, so Quilltip cannot confirm that a removed passkey is gone.'
  }
  if (!input.reading || input.reading.state !== 'complete') {
    return 'This is not finished. We could not check this account. A passkey you asked to remove may still work. Try again later.'
  }
  const costLine =
    input.waitReason === 'cost'
      ? ' The next step costs more on Stellar testnet today than Quilltip pays.'
      : ''
  if (
    onlyStayingKeyCanAct(input.reading, {
      expectedWasmHash: input.expectedWasmHash,
      verifierContractId: input.verifierContractId,
      stayingPublicKeyRaw: input.stayingPublicKeyRaw,
    })
  ) {
    return `This is not finished. Only your passkey can move money from this account on Stellar testnet now. Quilltip sends nothing from it until this is finished.${costLine} Try again later.`
  }
  return `This is not finished. A passkey you asked to remove can still move money from this account on Stellar testnet, outside Quilltip.${costLine} Try again later.`
}
