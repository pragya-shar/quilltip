/**
 * Backup passkey & recovery client helpers (lazy-loaded on demand, never
 * imported in any route's first load).
 *
 * - Plain-language copy for backup pairing, rule limits, archived entries,
 *   and fee-cap refusals.
 * - Re-exports the 6-word SHA-256 verification code (`backupVerificationCode`).
 * - Typed approval wrappers binding `approvePasskeyRequest` to the approving
 *   passkey's own `ruleId` and checking the exact account invocation before
 *   opening the system passkey sheet.
 */
import {
  approvePasskeyRequest,
  type PasskeyChain,
  type PasskeyRequest,
} from '@/lib/passkey/approve'
import type { LedgerReading } from '@/lib/passkey/ledgerClock'
import type { SignedBalanceCall } from '@/lib/balance/signer'

export {
  backupVerificationCode,
  type VerificationCodeInput,
} from './backupVerificationCode'

export const BACKUP_COPY = {
  differentStore:
    'Save your backup passkey on a different device or in a different password manager, so losing one does not lose both.',
  fullControl:
    'Either passkey can sign in, tip, or remove the other passkey on its own. Someone who has an unlocked lost device—or who uses a passkey outside Quilltip—can still move money or lock this account before you remove it.',
  lostDeviceLimit:
    'Removing a passkey takes one approval per step. Until every step is finished, someone with that unlocked device can still move money or change passkeys outside Quilltip.',
  rulesScanLimit:
    'Quilltip cannot remove passkeys from this account because it has more than 1,000 rules on the network. Quilltip can no longer check every rule, so it cannot confirm that a lost passkey is gone.',
  archivedRule:
    'One older entry on this account is archived on the network, so Quilltip cannot check all passkeys here right now.',
  /** Only valid when 0 removals have landed on an open account during a non-lost replace. */
  replaceFeeOverCap:
    'Network fees are too high right now. Nothing changed, and both passkeys still work.',
  /** Only valid when 0 removals have landed on a lost-device removal. */
  lostFeeOverCap:
    'Network fees are too high right now. The lost passkey still works.',
  addFeeOverCap:
    'Network fees are too high right now. Nothing changed, and no passkey was created.',
  addBlockedByRecoveryFee:
    'Network fees for recovery are too high right now. Nothing changed, and no passkey was created.',
} as const

export type BackupApprovalContext = {
  account: string
  credentialId: string
  publicKey: string
  ruleId: number
  chain: PasskeyChain
  ledger: () => LedgerReading | null
  credentials?: Pick<CredentialsContainer, 'get'>
  now?: () => number
  signal?: AbortSignal
}

export function approveBackupAdd(
  ctx: BackupApprovalContext,
  req: PasskeyRequest,
  target: { name: string; signerKey: string }
): Promise<SignedBalanceCall> {
  return approvePasskeyRequest(
    {
      ...ctx,
      expected: {
        call: 'add_context_rule',
        name: target.name,
        verifierContractId: ctx.chain.verifierContractId,
        signerKey: target.signerKey,
      },
    },
    req
  )
}

export function approveBackupRemove(
  ctx: BackupApprovalContext,
  req: PasskeyRequest,
  targetRuleId: number
): Promise<SignedBalanceCall> {
  return approvePasskeyRequest(
    {
      ...ctx,
      expected: {
        call: 'remove_context_rule',
        ruleId: targetRuleId,
      },
    },
    req
  )
}

export function approveBackupExpire(
  ctx: BackupApprovalContext,
  req: PasskeyRequest,
  target: { ruleId: number; validUntil: number }
): Promise<SignedBalanceCall> {
  return approvePasskeyRequest(
    {
      ...ctx,
      expected: {
        call: 'update_context_rule_valid_until',
        ruleId: target.ruleId,
        validUntil: target.validUntil,
      },
    },
    req
  )
}
