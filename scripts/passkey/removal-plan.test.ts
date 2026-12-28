import { describe, expect, it } from 'vitest'
import {
  BACKUP_RECOVERY_LATER_RESERVE_STROOPS,
  planBackupRemoval,
  planRaisedRecoveryReserve,
  planRecoveryReserves,
  recoveryPromptNotice,
  recoveryRuleReserveStroops,
  waitingRemovalNotice,
  type KnownAccountKey,
  type RemovalReason,
} from '../../convex/lib/passkey/removalPlan'
import { BACKUP_RECOVERY_MAX_FEE_STROOPS } from '../../convex/lib/passkey/backupSponsor'
import {
  classifyRules,
  distinctHealthyPublicKeys,
  onlyStayingKeyCanAct,
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'

const VERIFIER = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const POLICY = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const WASM_HASH = 'c514d35e'.padEnd(64, 'a')

const PUB_1 =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'
const PUB_2 =
  '047cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc4766997807775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1'
const PUB_3 =
  '04c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721211e780a5a8c6b29f33ef637f92b28558cf1248545c3cf892f0f5c528cf1f720'
const PUB_4 =
  '04d12dfb5289c8d4f81208b70270398c342296970a0bccb74c736fc7554494bf6356fbf3ca366cc23e8157854c13c58d6aac23f046ada30f8353e74f33039872ab'

const CRED_1 = 'Y3JlZC0xLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const CRED_1B = 'YWx0LWNyZWQtaWQtMTIzNDU2Nzg5MA'
const CRED_2 = 'Y3JlZC0yLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const CRED_2B = 'YWx0LWNyZWQtMi1pZC0xMjM0NTY3ODkw'
const CRED_3 = 'Y3JlZC0zLWRlc2lnbjEtMTIzNDU2Nzg5MA'
const CRED_STRAY = 'c3RyYXkta2V5LTEyMzQ1Njc4OTA'

const KEY_1 = signerKeyHexFor(PUB_1, CRED_1)!
const KEY_1B = signerKeyHexFor(PUB_1, CRED_1B)!
const KEY_2 = signerKeyHexFor(PUB_2, CRED_2)!
const KEY_2B = signerKeyHexFor(PUB_2, CRED_2B)!
const KEY_STRAY = signerKeyHexFor(PUB_3, CRED_STRAY)!

function healthyRule(
  id: number,
  keyHex: string,
  name = `Key ${id}`
): ResolvedRule {
  return {
    id,
    type: 'Default',
    of: [],
    name,
    validUntil: null,
    signerIds: [id + 1],
    policyIds: [],
    signers: [{ kind: 'External', verifier: VERIFIER, keyHex }],
    policies: [],
  }
}

function completeReading(rules: ResolvedRule[], ledger = 1_010): RulesReading {
  return {
    state: 'complete',
    ledger,
    next: rules.length ? Math.max(...rules.map((r) => r.id)) + 1 : 0,
    count: rules.length,
    wasm: WASM_HASH,
    rules,
  }
}

function errorCode(fn: () => unknown): string {
  try {
    fn()
  } catch (err) {
    const code = (err as { data?: { code?: unknown } })?.data?.code
    return typeof code === 'string' ? code : String(err)
  }
  return 'NO_ERROR'
}

const K1: KnownAccountKey = {
  credentialId: CRED_1,
  publicKeyRaw: PUB_1,
  active: true,
  proven: true,
  preferredRuleId: 0,
}

const K1_GONE: KnownAccountKey = {
  ...K1,
  active: false,
  removedInCurrentRecovery: true,
}

const K2_PROVEN: KnownAccountKey = {
  credentialId: CRED_2,
  publicKeyRaw: PUB_2,
  active: true,
  proven: true,
  preferredRuleId: 1,
}

const K2_UNPROVEN: KnownAccountKey = {
  credentialId: CRED_2,
  publicKeyRaw: PUB_2,
  active: true,
  proven: false,
  preferredRuleId: 1,
}

const K2B_SAME_PUB: KnownAccountKey = {
  credentialId: CRED_2B,
  publicKeyRaw: PUB_2,
  active: true,
  proven: true,
  preferredRuleId: 3,
}

describe('planBackupRemoval — required three-form removal policy and public-key identity', () => {
  describe('one key is one 65-byte public key everywhere', () => {
    it('counts two healthy rules with the same 65-byte public key as one key, never two', () => {
      const reading = completeReading([
        healthyRule(1, KEY_2),
        healthyRule(2, KEY_2, 'Duplicate'),
      ])
      const classification = classifyRules(
        reading as Extract<RulesReading, { state: 'complete' }>,
        {
          expectedWasmHash: WASM_HASH,
          verifierContractId: VERIFIER,
          knownSigners: [{ credentialId: CRED_2, publicKeyRaw: PUB_2 }],
        }
      )
      expect(classification.healthy).toHaveLength(2)
      expect(distinctHealthyPublicKeys(classification).size).toBe(1)
    })

    it('refuses naming the signing public key as lost or replaced even under another credential ID', () => {
      const reading = completeReading([
        healthyRule(1, KEY_2),
        healthyRule(3, KEY_2B),
      ])
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'lost', lostCredentialId: CRED_2B },
            opKind: 'backup_remove',
            reading,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K2_PROVEN, K2B_SAME_PUB],
            approverCredentialId: CRED_2,
            targetRuleId: 3,
          })
        )
      ).toBe('LAST_SIGNER_GUARD')

      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'replace', replaceCredentialId: CRED_2B },
            opKind: 'backup_remove',
            reading,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K2_PROVEN, K2B_SAME_PUB],
            approverCredentialId: CRED_2,
            targetRuleId: 3,
          })
        )
      ).toBe('LAST_SIGNER_GUARD')
    })

    it('allows stray removal of a second rule holding the same 65-byte public key under another credential ID', () => {
      const reading = completeReading([
        healthyRule(1, KEY_2),
        healthyRule(3, KEY_2B),
      ])
      const plan = planBackupRemoval({
        reason: { kind: 'stray' },
        opKind: 'backup_remove',
        reading,
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K2_PROVEN, K2B_SAME_PUB],
        approverCredentialId: CRED_2,
        targetRuleId: 3,
      })
      expect(plan.orderedTargetRuleIds).toEqual([3])
      expect(plan.quarantineCredentialId).toBeUndefined()
      expect(plan.targetCredentialId).toBeUndefined()
    })
  })

  describe('lost reason', () => {
    it('orders every active rule of the lost 65-byte public key first (including modified, policy, alt cred ID, multi-signer), then unknown and duplicate rules by ascending id', () => {
      const lostAltCredPolicyRule: ResolvedRule = {
        ...healthyRule(4, KEY_1B, 'K1 alt cred'),
        validUntil: 1_500,
        policyIds: [1],
        policies: [POLICY],
        signers: [
          { kind: 'External', verifier: VERIFIER, keyHex: KEY_STRAY },
          { kind: 'External', verifier: VERIFIER, keyHex: KEY_1B },
        ],
      }
      const strayRule = healthyRule(2, KEY_STRAY, 'Stray')
      const dupSurvivorRule = healthyRule(3, KEY_2, 'Duplicate K2')
      const reading = completeReading([
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
        strayRule,
        dupSurvivorRule,
        lostAltCredPolicyRule,
      ])
      const reason: RemovalReason = { kind: 'lost', lostCredentialId: CRED_1 }

      // Stray rule 2 or duplicate K2 rule 3 before lost key rules 0 & 4 -> refused.
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason,
            opKind: 'backup_remove',
            reading,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_UNPROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 2,
          })
        )
      ).toBe('BACKUP_LOST_KEY_FIRST')
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason,
            opKind: 'backup_remove',
            reading,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_UNPROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 3,
          })
        )
      ).toBe('BACKUP_LOST_KEY_FIRST')
      // Higher-numbered lost rule 4 before rule 0 -> refused out-of-order.
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason,
            opKind: 'backup_expire',
            reading,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_UNPROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 4,
          })
        )
      ).toBe('BACKUP_REMOVAL_OUT_OF_ORDER')

      // Step 1: rule 0 (unproven survivor allowed under `lost`).
      const step1 = planBackupRemoval({
        reason,
        opKind: 'backup_remove',
        reading,
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_UNPROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 0,
      })
      expect(step1.orderedTargetRuleIds).toEqual([0, 4, 2, 3])
      expect(step1.quarantineCredentialId).toBe(CRED_1)
      expect(step1.targetCredentialId).toBe(CRED_1)

      // Step 2: rule 4 (same 65-byte pubkey, alt cred ID, policy attached) must
      // still precede stray rule 2.
      const after0 = completeReading([
        healthyRule(1, KEY_2),
        strayRule,
        dupSurvivorRule,
        lostAltCredPolicyRule,
      ])
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason,
            opKind: 'backup_remove',
            reading: after0,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1_GONE, K2_UNPROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 2,
            fixedRecoveryTargets: [0, 4, 2, 3],
          })
        )
      ).toBe('BACKUP_LOST_KEY_FIRST')

      const step2 = planBackupRemoval({
        reason,
        opKind: 'backup_expire',
        reading: after0,
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1_GONE, K2_UNPROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 4,
        fixedRecoveryTargets: [0, 4, 2, 3],
      })
      expect(step2.orderedTargetRuleIds).toEqual([4, 2, 3])
      expect(step2.targetCredentialId).toBe(CRED_1)

      // Step 3: stray rule 2.
      const after4 = completeReading([
        healthyRule(1, KEY_2),
        strayRule,
        dupSurvivorRule,
      ])
      const step3 = planBackupRemoval({
        reason,
        opKind: 'backup_remove',
        reading: after4,
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1_GONE, K2_UNPROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 2,
        fixedRecoveryTargets: [0, 4, 2, 3],
      })
      expect(step3.orderedTargetRuleIds).toEqual([2, 3])
      expect(step3.targetCredentialId).toBeUndefined()

      // Step 4: duplicate K2 rule 3 (never targets or quarantines K2).
      const after2 = completeReading([healthyRule(1, KEY_2), dupSurvivorRule])
      const step4 = planBackupRemoval({
        reason,
        opKind: 'backup_remove',
        reading: after2,
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1_GONE, K2_UNPROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 3,
        fixedRecoveryTargets: [0, 4, 2, 3],
      })
      expect(step4.orderedTargetRuleIds).toEqual([3])
      expect(step4.quarantineCredentialId).toBeUndefined()
      expect(step4.targetCredentialId).toBeUndefined()
    })

    it('refuses unknown keys, old retired keys from prior recoveries, and rules added after list capture', () => {
      const reading = completeReading([
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
        healthyRule(2, KEY_STRAY),
      ])
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'lost', lostCredentialId: 'never-existed' },
            opKind: 'backup_remove',
            reading,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 0,
          })
        )
      ).toBe('BACKUP_UNKNOWN_LOST_KEY')

      // Retired key whose public key is nowhere on chain stays refused.
      const oldRetiredK3: KnownAccountKey = {
        credentialId: CRED_3,
        publicKeyRaw: PUB_4,
        active: false,
        proven: true,
        removedInCurrentRecovery: false,
      }
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'lost', lostCredentialId: CRED_3 },
            opKind: 'backup_remove',
            reading,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_UNPROVEN, oldRetiredK3],
            approverCredentialId: CRED_2,
            targetRuleId: 2,
          })
        )
      ).toBe('BACKUP_UNKNOWN_LOST_KEY')

      // Key retired by drift whose 65-byte public key is STILL active under
      // another credential ID can still be named as lost by an unproven survivor.
      const driftedK1: KnownAccountKey = {
        ...K1,
        active: false,
        removedInCurrentRecovery: false,
      }
      const driftPlan = planBackupRemoval({
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        opKind: 'backup_remove',
        reading: completeReading([
          healthyRule(1, KEY_2),
          healthyRule(2, KEY_STRAY),
          healthyRule(4, KEY_1B, 'K1 re-added'),
        ]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [driftedK1, K2_UNPROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 4,
      })
      expect(driftPlan.orderedTargetRuleIds).toEqual([4, 2])

      const withNewRule = completeReading([
        healthyRule(1, KEY_2),
        healthyRule(2, KEY_STRAY),
        healthyRule(5, KEY_STRAY, 'Added later'),
      ])
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'lost', lostCredentialId: CRED_1 },
            opKind: 'backup_remove',
            reading: withNewRule,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1_GONE, K2_UNPROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 5,
            fixedRecoveryTargets: [0, 2],
          })
        )
      ).toBe('BACKUP_RULE_NOT_IN_RECOVERY_LIST')
    })
  })

  describe('stray reason', () => {
    it('builds list of target + all unknown rules, finishes multi-rule stray cleanup, requires proven signer, and protects every known key', () => {
      const stray2 = healthyRule(2, KEY_STRAY)
      const stray5 = healthyRule(5, KEY_STRAY)
      const reading = completeReading([
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
        stray2,
        stray5,
      ])

      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'stray' },
            opKind: 'backup_remove',
            reading,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_UNPROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 2,
          })
        )
      ).toBe('BACKUP_SURVIVOR_UNPROVEN')

      const step1 = planBackupRemoval({
        reason: { kind: 'stray' },
        opKind: 'backup_remove',
        reading,
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 2,
      })
      expect(step1.orderedTargetRuleIds).toEqual([2, 5])

      const step2 = planBackupRemoval({
        reason: { kind: 'stray' },
        opKind: 'backup_remove',
        reading: completeReading([
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
          stray5,
        ]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 5,
        fixedRecoveryTargets: [2, 5],
      })
      expect(step2.orderedTargetRuleIds).toEqual([5])

      // Sole rule of known K1 refused under `stray`.
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'stray' },
            opKind: 'backup_remove',
            reading,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 0,
          })
        )
      ).toBe('BACKUP_TARGET_IS_KNOWN_KEY')
    })
  })

  describe('replace reason', () => {
    it('finishes a multi-rule list [0, 4, 2] including alt-cred rule and unknown rule, and starts when the lowest rule of the replaced key is non-Default', () => {
      const altCredRule = healthyRule(4, KEY_1B, 'K1 alt')
      const strayRule = healthyRule(2, KEY_STRAY)
      const reason: RemovalReason = {
        kind: 'replace',
        replaceCredentialId: CRED_1,
      }

      // Unproven signer refused under `replace`.
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason,
            opKind: 'backup_remove',
            reading: completeReading([
              healthyRule(0, KEY_1),
              healthyRule(1, KEY_2),
            ]),
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_UNPROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 0,
          })
        )
      ).toBe('BACKUP_SURVIVOR_UNPROVEN')

      // Step 1: rule 0 builds [0, 4, 2].
      const step1 = planBackupRemoval({
        reason,
        opKind: 'backup_remove',
        reading: completeReading([
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
          strayRule,
          altCredRule,
        ]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 0,
      })
      expect(step1.orderedTargetRuleIds).toEqual([0, 4, 2])
      expect(step1.quarantineCredentialId).toBe(CRED_1)
      expect(step1.targetCredentialId).toBe(CRED_1)

      // Step 2: after rule 0 is gone, rule 4 (same 65-byte pubkey, alt ID) is next.
      const step2 = planBackupRemoval({
        reason,
        opKind: 'backup_remove',
        reading: completeReading([
          healthyRule(1, KEY_2),
          strayRule,
          altCredRule,
        ]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1_GONE, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 4,
        fixedRecoveryTargets: [0, 4, 2],
      })
      expect(step2.orderedTargetRuleIds).toEqual([4, 2])

      // Step 3: after rule 4 is gone, unknown rule 2 finishes the list.
      const step3 = planBackupRemoval({
        reason,
        opKind: 'backup_remove',
        reading: completeReading([healthyRule(1, KEY_2), strayRule]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1_GONE, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 2,
        fixedRecoveryTargets: [0, 4, 2],
      })
      expect(step3.orderedTargetRuleIds).toEqual([2])
      expect(step3.targetCredentialId).toBeUndefined()

      // Lowest rule of replaced key is CallContract (rule 3), healthy rule is 5:
      // starting on 3 succeeds with [3, 5]; starting on 5 is out of order.
      const callsRule: ResolvedRule = {
        ...healthyRule(3, KEY_1, 'Calls'),
        type: 'CallContract',
        of: [VERIFIER],
      }
      const movedRule = healthyRule(5, KEY_1, 'Healthy')
      const nonHealthyLowest = completeReading([
        healthyRule(1, KEY_2),
        callsRule,
        movedRule,
      ])
      expect(
        planBackupRemoval({
          reason,
          opKind: 'backup_remove',
          reading: nonHealthyLowest,
          expectedWasmHash: WASM_HASH,
          verifierContractId: VERIFIER,
          accountKeys: [K1, K2_PROVEN],
          approverCredentialId: CRED_2,
          targetRuleId: 3,
        }).orderedTargetRuleIds
      ).toEqual([3, 5])
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason,
            opKind: 'backup_remove',
            reading: nonHealthyLowest,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 5,
          })
        )
      ).toBe('BACKUP_REMOVAL_OUT_OF_ORDER')
    })
  })

  describe('per-rule recovery reserves', () => {
    it('reserves 1 XLM for the first rule, 0.05 XLM for later ordinary rules, 1 XLM for policy rules, and defers overflow without blocking the first removal', () => {
      expect(
        recoveryRuleReserveStroops({
          isFirstInRecovery: true,
          hasPolicy: false,
        })
      ).toBe(BACKUP_RECOVERY_MAX_FEE_STROOPS)
      expect(
        recoveryRuleReserveStroops({
          isFirstInRecovery: false,
          hasPolicy: false,
        })
      ).toBe(BACKUP_RECOVERY_LATER_RESERVE_STROOPS)
      expect(
        recoveryRuleReserveStroops({
          isFirstInRecovery: false,
          hasPolicy: true,
        })
      ).toBe(BACKUP_RECOVERY_MAX_FEE_STROOPS)

      // 16 ordinary rules fit comfortably in a 10 XLM pool: 1 + 15 * 0.05 = 1.75 XLM.
      const sixteen = Array.from({ length: 16 }, (_, i) =>
        healthyRule(i, KEY_STRAY)
      )
      const allFit = planRecoveryReserves({
        orderedTargetRuleIds: sixteen.map((r) => r.id),
        rules: sixteen,
        availablePoolStroops: BigInt(100_000_000),
      })
      expect(allFit.reservedRuleIds).toHaveLength(16)
      expect(allFit.deferredRuleIds).toEqual([])
      expect(allFit.totalReservedStroops).toBe(BigInt(17_500_000))

      // 11 policy-blocked rules in a 10 XLM pool: first 10 reserve 10 XLM,
      // 11th waits for next day, and the first removal is NOT blocked.
      const elevenPolicy = Array.from({ length: 11 }, (_, i) => ({
        ...healthyRule(i, KEY_STRAY),
        policyIds: [1],
        policies: [POLICY],
      }))
      const partial = planRecoveryReserves({
        orderedTargetRuleIds: elevenPolicy.map((r) => r.id),
        rules: elevenPolicy,
        availablePoolStroops: BigInt(100_000_000),
      })
      expect(partial.reservedRuleIds).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
      expect(partial.deferredRuleIds).toEqual([10])
      expect(partial.totalReservedStroops).toBe(BigInt(100_000_000))

      // Never reserve a cheap rule behind an earlier policy rule that must wait.
      const blockedByPolicy = planRecoveryReserves({
        orderedTargetRuleIds: [0, 3, 5],
        rules: [
          healthyRule(0, KEY_1),
          { ...healthyRule(3, KEY_STRAY), policyIds: [1], policies: [POLICY] },
          healthyRule(5, KEY_STRAY),
        ],
        availablePoolStroops: BigInt(15_000_000),
      })
      expect(blockedByPolicy.reservedRuleIds).toEqual([0])
      expect(blockedByPolicy.deferredRuleIds).toEqual([3, 5])
      expect(blockedByPolicy.totalReservedStroops).toBe(BigInt(10_000_000))

      // Fewer than 1 XLM available stops the first removal cleanly.
      expect(
        errorCode(() =>
          planRecoveryReserves({
            orderedTargetRuleIds: [0, 1],
            rules: sixteen.slice(0, 2),
            availablePoolStroops: BigInt(9_999_999),
          })
        )
      ).toBe('BACKUP_POOL_EXHAUSTED')
    })

    it('handles raised reserve boundaries (0.05 stays, +1 stroop raises, 1.00 taken, +1 stroop waits, switch off waits, pool 1 stroop short waits)', () => {
      const base = BACKUP_RECOVERY_LATER_RESERVE_STROOPS // 500_000
      // 0.05 exactly stays at 0.05 (even with switch off or empty pool).
      expect(
        planRaisedRecoveryReserve({
          existingReserveStroops: base,
          neededFeeStroops: base,
          sponsorEnabled: false,
          availableTodayPoolStroops: BigInt(0),
        })
      ).toEqual({ kind: 'keep', reserveStroops: base })

      // One stroop above 0.05 raises when switch is on and today's pool fits.
      expect(
        planRaisedRecoveryReserve({
          existingReserveStroops: base,
          neededFeeStroops: base + BigInt(1),
          sponsorEnabled: true,
          availableTodayPoolStroops: base + BigInt(1),
        })
      ).toEqual({
        kind: 'raise',
        releaseReservedStroops: base,
        newReserveStroops: base + BigInt(1),
      })

      // 1.00 XLM exactly is taken.
      expect(
        planRaisedRecoveryReserve({
          existingReserveStroops: base,
          neededFeeStroops: BACKUP_RECOVERY_MAX_FEE_STROOPS,
          sponsorEnabled: true,
          availableTodayPoolStroops: BACKUP_RECOVERY_MAX_FEE_STROOPS,
        })
      ).toEqual({
        kind: 'raise',
        releaseReservedStroops: base,
        newReserveStroops: BACKUP_RECOVERY_MAX_FEE_STROOPS,
      })

      // One stroop above 1.00 XLM waits with BACKUP_FEE_OVER_CAP.
      expect(
        errorCode(() =>
          planRaisedRecoveryReserve({
            existingReserveStroops: base,
            neededFeeStroops: BACKUP_RECOVERY_MAX_FEE_STROOPS + BigInt(1),
            sponsorEnabled: true,
            availableTodayPoolStroops: BigInt(100_000_000),
          })
        )
      ).toBe('BACKUP_FEE_OVER_CAP')

      // Switch off waits with SPONSOR_DISABLED.
      expect(
        errorCode(() =>
          planRaisedRecoveryReserve({
            existingReserveStroops: base,
            neededFeeStroops: base + BigInt(1),
            sponsorEnabled: false,
            availableTodayPoolStroops: BigInt(100_000_000),
          })
        )
      ).toBe('SPONSOR_DISABLED')

      // Pool one stroop short waits with BACKUP_POOL_EXHAUSTED.
      expect(
        errorCode(() =>
          planRaisedRecoveryReserve({
            existingReserveStroops: base,
            neededFeeStroops: base + BigInt(1),
            sponsorEnabled: true,
            availableTodayPoolStroops: base,
          })
        )
      ).toBe('BACKUP_POOL_EXHAUSTED')
    })
  })

  describe('shared usability and safety guards across all three reasons', () => {
    it('enforces policy-only backup_expire, complete reading, pinned wasm, and pinned approverRuleId at claim', () => {
      const noPolicy = completeReading([
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
      ])
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'lost', lostCredentialId: CRED_1 },
            opKind: 'backup_expire',
            reading: noPolicy,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 0,
          })
        )
      ).toBe('BACKUP_EXPIRE_REQUIRES_POLICY')

      const withPolicy: ResolvedRule = {
        ...healthyRule(0, KEY_1),
        policyIds: [1],
        policies: [POLICY],
      }
      const policyPlan = planBackupRemoval({
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        opKind: 'backup_expire',
        reading: completeReading([withPolicy, healthyRule(1, KEY_2)]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        approverRuleId: 1,
        targetRuleId: 0,
      })
      expect(policyPlan.orderedTargetRuleIds).toEqual([0])

      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'lost', lostCredentialId: CRED_1 },
            opKind: 'backup_remove',
            reading: noPolicy,
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            approverRuleId: 9,
            targetRuleId: 0,
          })
        )
      ).toBe('APPROVER_RULE_UNHEALTHY')

      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'stray' },
            opKind: 'backup_remove',
            reading: {
              state: 'incomplete',
              ledger: 1_010,
              next: 3,
              count: 3,
              found: [0, 1],
              missingSigners: [],
              missingPolicies: [],
            },
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 2,
          })
        )
      ).toBe('RULES_INCOMPLETE_OR_ARCHIVED')

      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'replace', replaceCredentialId: CRED_1 },
            opKind: 'backup_remove',
            reading: noPolicy,
            expectedWasmHash: 'ff'.repeat(32),
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 0,
          })
        )
      ).toBe('ACCOUNT_WASM_MISMATCH')
    })
  })

  describe('waiting-removal and multi-step notices', () => {
    it('formats the multi-step notice only when more than one prompt is needed today', () => {
      expect(recoveryPromptNotice(0)).toBeNull()
      expect(recoveryPromptNotice(1)).toBeNull()
      expect(recoveryPromptNotice(3)).toBe(
        'Finish all 3 steps in one go. If you stop, a later step can cost more and may have to wait.'
      )
    })

    it('reports staying-key-only strictly when every non-ended rule has one matching External signer and no policy', () => {
      const common = {
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        stayingPublicKeyRaw: PUB_2,
      }
      const altCredK2 = signerKeyHexFor(
        PUB_2,
        'YWx0LWNyZWQtMi1wYXNza2V5LTEyMzQ1Njc4OTA'
      )!
      const endedK1: ResolvedRule = {
        ...healthyRule(0, KEY_1),
        validUntil: 1_009,
      }
      const stayingOnlyReading = completeReading([
        endedK1,
        healthyRule(1, KEY_2),
        healthyRule(2, altCredK2, 'Duplicate staying key'),
      ])
      expect(onlyStayingKeyCanAct(stayingOnlyReading, common)).toBe(true)
      expect(
        waitingRemovalNotice({
          ...common,
          reading: stayingOnlyReading,
          waitReason: 'pool',
        })
      ).toBe(
        'This is not finished. Only your passkey can move money from this account on Stellar testnet now. Quilltip sends nothing from it until this is finished. Try again later.'
      )
      expect(
        waitingRemovalNotice({
          ...common,
          reading: stayingOnlyReading,
          waitReason: 'cost',
        })
      ).toBe(
        'This is not finished. Only your passkey can move money from this account on Stellar testnet now. Quilltip sends nothing from it until this is finished. The next step costs more on Stellar testnet today than Quilltip pays. Try again later.'
      )

      // A zero-signer policy rule lets anyone act without a passkey signature:
      // must NEVER report that only the staying passkey can move money.
      const policyOnlyRule: ResolvedRule = {
        id: 3,
        type: 'Default',
        of: [],
        name: 'Policy only',
        validUntil: null,
        signerIds: [],
        policyIds: [1],
        signers: [],
        policies: [POLICY],
      }
      const withPolicyOnly = completeReading([
        healthyRule(1, KEY_2),
        policyOnlyRule,
      ])
      expect(onlyStayingKeyCanAct(withPolicyOnly, common)).toBe(false)
      expect(
        waitingRemovalNotice({
          ...common,
          reading: withPolicyOnly,
          waitReason: 'cost',
        })
      ).toBe(
        'This is not finished. A passkey you asked to remove can still move money from this account on Stellar testnet, outside Quilltip. The next step costs more on Stellar testnet today than Quilltip pays. Try again later.'
      )

      // A rule carrying a policy alongside the staying key also fails the strict check.
      const stayingWithPolicy: ResolvedRule = {
        ...healthyRule(4, KEY_2),
        policyIds: [1],
        policies: [POLICY],
      }
      expect(
        onlyStayingKeyCanAct(
          completeReading([healthyRule(1, KEY_2), stayingWithPolicy]),
          common
        )
      ).toBe(false)

      // Another active passkey key still on the account -> other-rule-left text without cost sentence when not cost.
      const anotherKeyLeft = completeReading([
        healthyRule(0, KEY_1),
        healthyRule(1, KEY_2),
      ])
      expect(
        waitingRemovalNotice({
          ...common,
          reading: anotherKeyLeft,
          waitReason: 'sponsor_off',
        })
      ).toBe(
        'This is not finished. A passkey you asked to remove can still move money from this account on Stellar testnet, outside Quilltip. Try again later.'
      )

      // Unread chain (incomplete or null) -> third text, never claims safety or cost.
      expect(
        waitingRemovalNotice({
          ...common,
          reading: null,
          waitReason: 'cost',
        })
      ).toBe(
        'This is not finished. We could not check this account. A passkey you asked to remove may still work. Try again later.'
      )

      // Above 1,000 rule numbers -> plain scan-limit disclosure.
      expect(
        waitingRemovalNotice({
          ...common,
          reading: { state: 'too-many', next: 1_001 },
          waitReason: 'other',
        })
      ).toMatch(/more than 1,000 rule numbers/i)
    })
  })

  describe('stray protection for known keys and take-over rule exclusions', () => {
    it('refuses stray removal when a known passkey only survives in a dated or policy-bearing rule', () => {
      const datedK1: ResolvedRule = {
        ...healthyRule(0, KEY_1),
        validUntil: 900_000,
      }
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'stray' },
            opKind: 'backup_remove',
            reading: completeReading([datedK1, healthyRule(1, KEY_2)]),
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 0,
          })
        )
      ).toBe('BACKUP_TARGET_IS_KNOWN_KEY')

      const policyK1: ResolvedRule = {
        ...healthyRule(0, KEY_1),
        policyIds: [1],
        policies: [POLICY],
      }
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'stray' },
            opKind: 'backup_remove',
            reading: completeReading([policyK1, healthyRule(1, KEY_2)]),
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 0,
          })
        )
      ).toBe('BACKUP_TARGET_IS_KNOWN_KEY')
    })

    it('excludes an in-flight target rule from approver selection and defers it behind the next target during take-over', () => {
      const k2Dup = healthyRule(4, KEY_2, 'K2 duplicate')
      const plan = planBackupRemoval({
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        opKind: 'backup_remove',
        reading: completeReading([
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
          k2Dup,
        ]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 0,
        excludedApproverRuleId: 1,
        excludedFirstTargetRuleId: 1,
      })
      expect(plan.approverRule.id).toBe(4)
      expect(plan.orderedTargetRuleIds).toEqual([0, 1])

      // When K1 has two rules and rule 0 is already in flight, rule 2 goes first and rule 0 stays next.
      const k1Dup = healthyRule(2, KEY_1, 'K1 duplicate')
      const deferred = planBackupRemoval({
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        opKind: 'backup_remove',
        reading: completeReading([
          healthyRule(0, KEY_1),
          healthyRule(1, KEY_2),
          k1Dup,
        ]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 2,
        excludedFirstTargetRuleId: 0,
      })
      expect(deferred.orderedTargetRuleIds).toEqual([2, 0])
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'lost', lostCredentialId: CRED_1 },
            opKind: 'backup_remove',
            reading: completeReading([
              healthyRule(0, KEY_1),
              healthyRule(1, KEY_2),
              k1Dup,
            ]),
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 0,
            excludedFirstTargetRuleId: 0,
          })
        )
      ).toBe('BACKUP_TARGET_IN_FLIGHT')
    })

    it('moves policy rules ending at or before expireAtLedger behind actionable rules and does not let them block lost-passkey-first', () => {
      const guardedSoon: ResolvedRule = {
        ...healthyRule(3, KEY_1, 'K1 guarded soon'),
        policies: [POLICY],
        policyIds: [1],
        validUntil: 1_040,
      }
      const guardedLater: ResolvedRule = {
        ...healthyRule(3, KEY_1, 'K1 guarded later'),
        policies: [POLICY],
        policyIds: [1],
        validUntil: 1_110,
      }
      const plainSoon: ResolvedRule = {
        ...healthyRule(3, KEY_1, 'K1 plain soon'),
        validUntil: 1_040,
      }
      const plainK1 = healthyRule(4, KEY_1, 'K1 plain')
      const strayPlain = healthyRule(5, KEY_STRAY, 'Unknown plain')
      const expireAtLedger = 1_046

      // 1. K1 has a policy rule ending at 1040 (<= 1046) and a plain rule 4:
      //    expiring rule 3 is refused as ending soon; removing rule 4 goes first.
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'lost', lostCredentialId: CRED_1 },
            opKind: 'backup_expire',
            reading: completeReading([
              healthyRule(1, KEY_2),
              guardedSoon,
              plainK1,
            ]),
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 3,
            expireAtLedger,
          })
        )
      ).toBe('BACKUP_RULE_ENDING_SOON')

      const removePlain = planBackupRemoval({
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        opKind: 'backup_remove',
        reading: completeReading([healthyRule(1, KEY_2), guardedSoon, plainK1]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 4,
        expireAtLedger,
      })
      expect(removePlain.orderedTargetRuleIds).toEqual([4, 3])
      expect(removePlain.quarantineCredentialId).toBe(CRED_1)

      // 2. When K1 only has a soon-ending policy rule, it does not block an unknown rule behind it.
      const removeUnknown = planBackupRemoval({
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        opKind: 'backup_remove',
        reading: completeReading([
          healthyRule(1, KEY_2),
          guardedSoon,
          strayPlain,
        ]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 5,
        expireAtLedger,
      })
      expect(removeUnknown.orderedTargetRuleIds).toEqual([5, 3])
      expect(removeUnknown.quarantineCredentialId).toBe(CRED_1)

      // 3. When K1 still has an actionable rule 4 beside soon-ending rule 3, rule 4 still precedes unknown rule 5.
      expect(
        errorCode(() =>
          planBackupRemoval({
            reason: { kind: 'lost', lostCredentialId: CRED_1 },
            opKind: 'backup_remove',
            reading: completeReading([
              healthyRule(1, KEY_2),
              guardedSoon,
              plainK1,
              strayPlain,
            ]),
            expectedWasmHash: WASM_HASH,
            verifierContractId: VERIFIER,
            accountKeys: [K1, K2_PROVEN],
            approverCredentialId: CRED_2,
            targetRuleId: 5,
            expireAtLedger,
          })
        )
      ).toBe('BACKUP_LOST_KEY_FIRST')

      // 4. Policy rule ending after expireAtLedger (1110 > 1046) stays first.
      const expireLater = planBackupRemoval({
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        opKind: 'backup_expire',
        reading: completeReading([
          healthyRule(1, KEY_2),
          guardedLater,
          plainK1,
        ]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 3,
        expireAtLedger,
      })
      expect(expireLater.orderedTargetRuleIds).toEqual([3, 4])

      // 5. Plain rule without a policy ending at 1040 stays actionable first so it is removed immediately.
      const removePlainSoon = planBackupRemoval({
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        opKind: 'backup_remove',
        reading: completeReading([healthyRule(1, KEY_2), plainSoon, plainK1]),
        expectedWasmHash: WASM_HASH,
        verifierContractId: VERIFIER,
        accountKeys: [K1, K2_PROVEN],
        approverCredentialId: CRED_2,
        targetRuleId: 3,
        expireAtLedger,
      })
      expect(removePlainSoon.orderedTargetRuleIds).toEqual([3, 4])
    })
  })
})
