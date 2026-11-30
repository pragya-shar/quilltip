/**
 * Sign-in challenges that need no stored row until they are used.
 *
 * A passkey-only reader has no other way in, so nobody else's traffic may
 * block a sign-in: issuing a sign-in challenge writes nothing and counts
 * against no shared limit. The challenge is a token signed by this backend
 * (HMAC-SHA256 with a key derived from its Convex Auth signing key):
 * `base64url(payload) "." base64url(mac)`, where the payload names the
 * purpose, the origin and relying party it was issued for, its expiry and a
 * nonce, and optionally the one credential it is for (a sign-in with the
 * passkey just made). The authenticator signs sha256 of the token. A row is written only
 * when a sign-in with it succeeds, keyed by the nonce, until it expires, so
 * the same assertion cannot be used twice.
 */
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import { CHALLENGE_TTL_MS, PasskeyRefusal } from './webauthn'
import { PasskeyConfigError } from './config'

type Payload = {
  v: 1
  p: 'signIn'
  /** The origin it was issued for. */
  o: string
  /** The relying party id. */
  r: string
  /** Expiry, ms since the epoch. */
  e: number
  /** 16 random bytes, base64url. */
  n: string
  /** The one credential this sign-in is for, when it names one. */
  c?: string
}

/** A WebAuthn credential id: 16 to 1023 bytes, base64url. */
export function isCredentialId(id: string): boolean {
  return isoBase64URL.isBase64URL(id) && id.length >= 22 && id.length <= 1364
}

export type OpenedSignInChallenge = {
  origin: string
  rpId: string
  expiresAt: number
  nonce: string
  /** What the authenticator signed: base64url(sha256(token)). */
  challenge: string
  /** The one credential it is for, or null for any passkey of this site. */
  credentialId: string | null
}

const enc = new TextEncoder()
const KEY_LABEL = 'quilltip passkey sign-in challenge v1\n'

async function macKey(
  env: Record<string, string | undefined>
): Promise<CryptoKey> {
  const secret = env.JWT_PRIVATE_KEY
  if (!secret) throw new PasskeyConfigError('JWT_PRIVATE_KEY is not set.')
  const raw = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(KEY_LABEL + secret)
  )
  return crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )
}

async function challengeOf(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(token))
  return isoBase64URL.fromBuffer(new Uint8Array(digest))
}

export async function issueSignInChallenge(
  env: Record<string, string | undefined>,
  origin: string,
  rpId: string,
  now: number,
  credentialId: string | null = null
): Promise<{ token: string; challenge: string; expiresAt: number }> {
  const nonce = new Uint8Array(16)
  crypto.getRandomValues(nonce)
  const payload: Payload = {
    v: 1,
    p: 'signIn',
    o: origin,
    r: rpId,
    e: now + CHALLENGE_TTL_MS,
    n: isoBase64URL.fromBuffer(nonce),
    ...(credentialId ? { c: credentialId } : {}),
  }
  const body = isoBase64URL.fromUTF8String(JSON.stringify(payload))
  const mac = await crypto.subtle.sign(
    'HMAC',
    await macKey(env),
    enc.encode(body)
  )
  const token = `${body}.${isoBase64URL.fromBuffer(new Uint8Array(mac))}`
  return { token, challenge: await challengeOf(token), expiresAt: payload.e }
}

/**
 * Opens a token this backend issued: refuses a forged or altered one, one
 * for another purpose, and an expired one. Whether it was already used is
 * checked when the sign-in is recorded.
 */
export async function openSignInChallenge(
  env: Record<string, string | undefined>,
  token: string,
  now: number
): Promise<OpenedSignInChallenge> {
  const notFound = () =>
    new PasskeyRefusal(
      'CHALLENGE_NOT_FOUND',
      'That is not a sign-in challenge of ours.'
    )
  const parts = token.split('.')
  if (
    parts.length !== 2 ||
    !isoBase64URL.isBase64URL(parts[0]!) ||
    !isoBase64URL.isBase64URL(parts[1]!) ||
    token.length > 2600
  ) {
    throw notFound()
  }
  const [body, mac] = parts as [string, string]
  const ok = await crypto.subtle.verify(
    'HMAC',
    await macKey(env),
    isoBase64URL.toBuffer(mac),
    enc.encode(body)
  )
  if (!ok) throw notFound()
  let payload: Payload
  try {
    payload = JSON.parse(isoBase64URL.toUTF8String(body)) as Payload
  } catch {
    throw notFound()
  }
  if (
    payload.v !== 1 ||
    payload.p !== 'signIn' ||
    typeof payload.o !== 'string' ||
    typeof payload.r !== 'string' ||
    typeof payload.n !== 'string' ||
    !Number.isFinite(payload.e) ||
    (payload.c !== undefined &&
      (typeof payload.c !== 'string' || !isCredentialId(payload.c)))
  ) {
    throw notFound()
  }
  if (now > payload.e) {
    throw new PasskeyRefusal(
      'CHALLENGE_EXPIRED',
      'Start again: that request has ended.'
    )
  }
  return {
    origin: payload.o,
    rpId: payload.r,
    expiresAt: payload.e,
    nonce: payload.n,
    challenge: await challengeOf(token),
    credentialId: payload.c ?? null,
  }
}
