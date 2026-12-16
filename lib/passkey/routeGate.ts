/**
 * What the site's passkey routes share (`app/api/passkey/registration`,
 * `app/api/passkey/add`): the signed caller key, and the code a refusal
 * passes on. The caller's address is turned into a keyed hash here and goes
 * no further. No key is signed unless the site runs on Vercel and Vercel
 * named the caller (`callerGroup`); a hosted backend then refuses.
 */
import {
  callerKey,
  signGate,
  type CallerGate,
  type GatePurpose,
} from '@/convex/lib/passkey/callerGate'
import { callerGroup } from './callerAddress'

export async function gateFor(
  request: Request,
  purpose: GatePurpose,
  env: Record<string, string | undefined> = process.env
): Promise<CallerGate | undefined> {
  const secret = env.PASSKEY_GATE_SECRET?.trim()
  const group = callerGroup(request.headers, env)
  if (!secret || !group) return undefined
  return signGate(secret, await callerKey(secret, group), Date.now(), purpose)
}

/** The refusal's code, and nothing else of the error. */
export function codeOf(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data
  if (data && typeof data === 'object' && 'code' in data) {
    return String((data as { code: unknown }).code)
  }
  return 'PASSKEY_FAILED'
}
