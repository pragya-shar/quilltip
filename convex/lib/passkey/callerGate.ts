/**
 * The per-caller limit in front of passkey registration.
 *
 * Convex never sees a caller's network address, so the site's own route
 * (`app/api/passkey/registration/route.ts`) reads it, turns it into a caller
 * key (an HMAC with `PASSKEY_GATE_SECRET`, so the address itself is never
 * sent or stored), and signs that key with the time. `beginRegistration`
 * accepts only a key signed in the last minute. Per key it counts the
 * challenges it issues (generously: an open create screen renews one every
 * few minutes) and, when the answer comes, the accounts made. Both sides
 * hold the same secret; the browser never does.
 *
 * With no secret set, a local site (relying party `localhost`) needs no key;
 * any other site refuses registration.
 */
import { isoBase64URL } from '@simplewebauthn/server/helpers'

export type CallerGate = { caller: string; at: number; mac: string }

/**
 * What a signed key is for, inside the signed text: a key signed for one
 * route opens no other. 'passkey': the passkey routes (registration and
 * adding a passkey share one per-caller count). 'handle-check': the link
 * check before sign-up (app/api/handles/check). 'practice-first': the
 * first-gift budget for this connection on this UTC day. 'practice-check':
 * read-only check of the two services, never valid for a gift.
 */
export type GatePurpose =
  | 'passkey'
  | 'handle-check'
  | 'practice-first'
  | 'practice-check'

/** A signed key is accepted for this long after it was signed. */
export const GATE_MAX_AGE_MS = 60_000

/**
 * Registration challenges one caller may be issued per 10 minutes, the
 * length of the shared challenge window (`CHALLENGES_PER_WINDOW`), so one
 * caller takes at most a thirtieth of it. A create screen left open and
 * shown asks for up to 3 in that time, so about 6 such screens behind one
 * shared address (a home, a campus, a carrier) fit; a seventh is told the
 * network is busy, and asked again later. A hidden page renews nothing.
 */
export const CHALLENGES_PER_CALLER = 20
export const CALLER_CHALLENGE_WINDOW_MS = 10 * 60_000
/** The hour over which a caller's accounts are counted. */
export const CALLER_WINDOW_MS = 60 * 60_000
/**
 * New passkey accounts one caller may make, per hour and per day. Checked
 * before the system sheet (so a device is not left with a passkey for
 * nothing) and counted when the account is made. Past either, the person
 * is told so: before the sheet `PASSKEY_BUSY_NETWORK` (no passkey made);
 * after it, for answers begun together, `PASSKEY_NETWORK_FULL` (a passkey
 * was saved that cannot sign in).
 *
 * Many readers share one address (a mobile carrier, an office, a campus),
 * so these leave room for them. A day's 30 stay below the practice grant
 * fee budget at its default (50 grants a day). The practice day budgets,
 * not these caps, are the ceiling on new readers' first gifts per day.
 * Reviewed again before mainnet.
 */
export const ACCOUNTS_PER_CALLER_HOUR = 20
export const ACCOUNTS_PER_CALLER_DAY = 30
export const CALLER_DAY_MS = 24 * 60 * 60_000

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

/** Signs a caller key with the time, for one purpose (the site's route). */
export async function signGate(
  secret: string,
  caller: string,
  now: number,
  purpose: GatePurpose
): Promise<CallerGate> {
  return {
    caller,
    at: now,
    mac: await hmac(secret, GATE_LABEL, `${purpose}.${caller}.${now}`),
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
  now: number,
  purpose: GatePurpose
): Promise<{ ok: true; caller: string | null } | { ok: false }> {
  const secret = env.PASSKEY_GATE_SECRET?.trim()
  if (!secret)
    return local && !gate ? { ok: true, caller: null } : { ok: false }
  if (!gate) return { ok: false }
  if (!/^[A-Za-z0-9_-]{43}$/.test(gate.caller)) return { ok: false }
  if (!Number.isFinite(gate.at) || Math.abs(now - gate.at) > GATE_MAX_AGE_MS) {
    return { ok: false }
  }
  const expected = await hmac(
    secret,
    GATE_LABEL,
    `${purpose}.${gate.caller}.${gate.at}`
  )
  return sameText(expected, gate.mac)
    ? { ok: true, caller: gate.caller }
    : { ok: false }
}
