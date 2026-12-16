/**
 * The one passkey `BalanceSigner`: every passkey approval of a balance call
 * goes through it (a new device key, Add money). The approval itself, its
 * checks and the signature are `lib/passkey/approve.ts`, shared with turning
 * tips on for an article; this module only makes the balance signer, so a
 * page that never signs a balance call never loads it.
 */
import {
  approvePasskeyRequest,
  type PasskeySignerOptions,
} from '@/lib/passkey/approve'
import type {
  BalanceSigner,
  PreparedBalanceCall,
  SignedBalanceCall,
} from './signer'

export * from '@/lib/passkey/approve'

export function createPasskeyBalanceSigner(
  o: PasskeySignerOptions
): BalanceSigner {
  return {
    kind: 'passkey',
    address: o.account,
    approve(req: PreparedBalanceCall): Promise<SignedBalanceCall> {
      return approvePasskeyRequest(o, req)
    },
  }
}
