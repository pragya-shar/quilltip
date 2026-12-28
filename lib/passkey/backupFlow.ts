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
    'Either passkey can sign in, tip, withdraw, or remove the other passkey on its own. Using your passkey outside Quilltip can still lock this account permanently.',
  rulesScanLimit:
    'This account has more rules on the network than Quilltip can check safely. Automatic recovery is paused; sign in with your passkey to move your funds to a new account.',
  archivedRule:
    'One older rule on this account is archived on the network, so Quilltip cannot confirm all passkeys automatically right now. Your current passkey still works; restore the archived entry or move to a new account before changing passkeys.',
  recoveryFeeOverCap:
    'Network fees are too high right now. Nothing changed, and both passkeys still work.',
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
