/**
 * WebAuthn checks with `@simplewebauthn/server`, against a challenge this
 * backend issued and consumed. Pure: no database, no environment.
 *
 * Registration uses `attestation: 'none'`, so nothing in a registration is
 * signed by the authenticator: these checks protect a real browser (origin,
 * relying party, the challenge it was given), they do not prove that a real
 * authenticator made the key. A forged registration can only bind a key its
 * sender holds (or one nobody holds) to a new account of its own.
 */
import {
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import {
  convertCOSEtoPKCS,
  isoBase64URL,
  isoUint8Array,
} from '@simplewebauthn/server/helpers'

/** ES256 (P-256): the only algorithm the account's WebAuthn verifier takes. */
export const COSE_ES256 = -7
/** Lifetime of an issued challenge. */
export const CHALLENGE_TTL_MS = 5 * 60_000
export const WEBAUTHN_TIMEOUT_MS = 120_000
/** WebAuthn credential ids are 16 to 1023 bytes. */
export const MIN_CREDENTIAL_ID_BYTES = 16
export const MAX_CREDENTIAL_ID_BYTES = 1023

export type IssuedChallenge = {
  challenge: string
  origin: string
  rpId: string
}

export type VerifiedRegistration = {
  credentialId: string
  publicKey: string
  publicKeyRaw: string
  counter: number
  transports?: string[]
  backupEligible: boolean
  backedUp: boolean
  aaguid: string
}

export type StoredCredential = {
  credentialId: string
  publicKey: string
  counter: number
  userHandle: string
  transports?: string[]
}

export class PasskeyRefusal extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

const refuse = (code: string, message: string): never => {
  throw new PasskeyRefusal(code, message)
}

/** 32 random bytes, base64url. */
export function newChallenge(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return isoBase64URL.fromBuffer(bytes)
}

/** A random WebAuthn user id (16 bytes, base64url). */
export function newUserHandle(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return isoBase64URL.fromBuffer(bytes)
}

/** Parses a JSON string sent by the client as a credential response. */
export function parseResponse<T extends { id: string; rawId: string }>(
  value: unknown
): T {
  if (typeof value !== 'string' || value.length > 16_384) {
    refuse('PASSKEY_INVALID', 'The passkey response is missing.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(value as string)
  } catch {
    refuse('PASSKEY_INVALID', 'The passkey response is not JSON.')
  }
  const r = parsed as T
  if (
    !r ||
    typeof r !== 'object' ||
    typeof r.id !== 'string' ||
    r.id !== r.rawId ||
    !isoBase64URL.isBase64URL(r.id)
  ) {
    refuse('PASSKEY_INVALID', 'The passkey response is not valid.')
  }
  return r
}

/** Checks a registration against the challenge it answers. */
export async function checkRegistration(
  response: RegistrationResponseJSON,
  issued: IssuedChallenge
): Promise<VerifiedRegistration> {
  let result
  try {
    result = await verifyRegistrationResponse({
      response,
      expectedChallenge: issued.challenge,
      expectedOrigin: issued.origin,
      expectedRPID: issued.rpId,
      expectedType: 'webauthn.create',
      requireUserPresence: true,
      requireUserVerification: true,
      supportedAlgorithmIDs: [COSE_ES256],
    })
  } catch {
    // The library's text names origins and ids: it stays here.
    return refuse('PASSKEY_NOT_VERIFIED', 'The registration did not verify.')
  }
  if (!result.verified) {
    return refuse('PASSKEY_NOT_VERIFIED', 'The registration did not verify.')
  }
  const info = result.registrationInfo
  if (info.credential.id !== response.id) {
    refuse('PASSKEY_NOT_VERIFIED', 'The credential id does not match.')
  }
  // WebAuthn ids are 16 to 1023 bytes; the account's signer (and the
  // sponsor's check of it) takes no other.
  const idBytes = isoBase64URL.toBuffer(info.credential.id).length
  if (idBytes < MIN_CREDENTIAL_ID_BYTES || idBytes > MAX_CREDENTIAL_ID_BYTES) {
    refuse('PASSKEY_NOT_VERIFIED', 'The credential id is not 16 to 1023 bytes.')
  }
  const raw = convertCOSEtoPKCS(info.credential.publicKey)
  if (raw.length !== 65 || raw[0] !== 0x04) {
    refuse(
      'PASSKEY_NOT_VERIFIED',
      'The key is not an uncompressed P-256 point.'
    )
  }
  // Nothing in a registration is signed, so the key itself must be checked:
  // a point off the curve would make an account nobody can ever sign for.
  try {
    await crypto.subtle.importKey(
      'raw',
      raw,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    )
  } catch {
    refuse('PASSKEY_NOT_VERIFIED', 'The key is not a P-256 point.')
  }
  return {
    credentialId: info.credential.id,
    publicKey: isoBase64URL.fromBuffer(info.credential.publicKey),
    publicKeyRaw: isoUint8Array.toHex(raw),
    counter: info.credential.counter,
    transports: response.response.transports?.slice(0, 8),
    backupEligible: info.credentialDeviceType === 'multiDevice',
    backedUp: info.credentialBackedUp,
    aaguid: info.aaguid,
  }
}

/** Checks a sign-in assertion; returns the new sign count. */
export async function checkAssertion(
  response: AuthenticationResponseJSON,
  issued: IssuedChallenge,
  stored: StoredCredential
): Promise<{ counter: number; backedUp: boolean }> {
  if (response.id !== stored.credentialId) {
    refuse('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
  }
  if (
    response.response.userHandle !== undefined &&
    response.response.userHandle !== stored.userHandle
  ) {
    refuse('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
  }
  let result
  try {
    result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: issued.challenge,
      expectedOrigin: issued.origin,
      expectedRPID: issued.rpId,
      expectedType: 'webauthn.get',
      requireUserVerification: true,
      credential: {
        id: stored.credentialId,
        publicKey: isoBase64URL.toBuffer(stored.publicKey),
        counter: stored.counter,
      },
    })
  } catch {
    // One answer for an unknown passkey, a bad signature or a cloned one.
    return refuse('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
  }
  if (!result.verified) {
    refuse('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
  }
  return {
    counter: result.authenticationInfo.newCounter,
    backedUp: result.authenticationInfo.credentialBackedUp,
  }
}
