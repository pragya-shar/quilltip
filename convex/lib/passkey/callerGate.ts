/**
 * The per-caller limit in front of passkey registration.
 *
 * Convex never sees a caller's network address, so the site's own route
 * (`app/api/passkey/registration/route.ts`) reads it, turns it into a caller
 * key (an HMAC with `PASSKEY_GATE_SECRET`, so the address itself is never
 * sent or stored), and signs that key with the time. `beginRegistration`
 * accepts only a key signed in the last minute, and counts registrations
 * per key. Both sides hold the same secret; the browser never does.
 *
 * With no secret set, a local site (relying party `localhost`) needs no key;
 * any other site refuses registration.
 */
import { isoBase64URL } from '@simplewebauthn/server/helpers'

export type CallerGate = { caller: string; at: number; mac: string }

/** A signed key is accepted for this long after it was signed. */
export const GATE_MAX_AGE_MS = 60_000

/**
 * Registrations one network address may begin per window. Many people can
 * share one address (a campus, a mobile carrier), so it is set for a busy
 * shared network, not one person; past it they are told the network is
 * busy and offered email (`PASSKEY_BUSY_NETWORK`).
 */
export const REGISTRATIONS_PER_CALLER = 20
export const CALLER_WINDOW_MS = 60 * 60_000

const enc = new TextEncoder()
const CALLER_LABEL = 'quilltip passkey caller v1\n'
const GATE_LABEL = 'quilltip passkey gate v1\n'

async function hmac(secret: string, label: string, text: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(label + secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(text))
  return isoBase64URL.fromBuffer(new Uint8Array(mac))
}

/** The caller key for a network address: never the address itself. */
export function callerKey(secret: string, address: string): Promise<string> {
  return hmac(secret, CALLER_LABEL, address)
}

/** Signs a caller key with the time (the site's route). */
export async function signGate(
  secret: string,
  caller: string,
  now: number
): Promise<CallerGate> {
  return {
    caller,
    at: now,
    mac: await hmac(secret, GATE_LABEL, `${caller}.${now}`),
  }
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * The caller to count, or null when none is needed (a local site with no
 * secret). Throws nothing: `ok: false` means refuse.
 */
export async function openGate(
  env: Record<string, string | undefined>,
  gate: CallerGate | undefined,
  local: boolean,
  now: number
): Promise<{ ok: true; caller: string | null } | { ok: false }> {
  const secret = env.PASSKEY_GATE_SECRET?.trim()
  if (!secret)
    return local && !gate ? { ok: true, caller: null } : { ok: false }
  if (!gate) return { ok: false }
  if (!/^[A-Za-z0-9_-]{43}$/.test(gate.caller)) return { ok: false }
  if (!Number.isFinite(gate.at) || Math.abs(now - gate.at) > GATE_MAX_AGE_MS) {
    return { ok: false }
  }
  const expected = await hmac(secret, GATE_LABEL, `${gate.caller}.${gate.at}`)
  return sameText(expected, gate.mac)
    ? { ok: true, caller: gate.caller }
    : { ok: false }
}
