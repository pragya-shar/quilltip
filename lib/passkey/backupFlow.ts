/**
 * Backup passkey & recovery client helpers (lazy-loaded on demand, never
 * imported in any route's first load).
 *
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
