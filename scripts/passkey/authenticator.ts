/**
 * A software passkey authenticator for tests: real P-256 keys (WebCrypto),
 * real authenticator data and CBOR, `attestation: 'none'`. Each option lets
 * a test break one thing the server must refuse.
 */
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'
import {
  isoBase64URL,
  isoCBOR,
  isoUint8Array,
} from '@simplewebauthn/server/helpers'

const UP = 0x01
const UV = 0x04
const BE = 0x08
const BS = 0x10
const AT = 0x40

export type SoftCredential = {
  id: string
  keys: CryptoKeyPair
  counter: number
  userHandle: string
}

type Bytes = Uint8Array<ArrayBuffer>
/** A copy backed by a plain ArrayBuffer, as the WebCrypto types ask. */
const bytes = (x: Uint8Array): Bytes => new Uint8Array(x)

async function sha256(data: Uint8Array | string): Promise<Bytes> {
  const input =
    typeof data === 'string' ? new TextEncoder().encode(data) : bytes(data)
  return new Uint8Array(await crypto.subtle.digest('SHA-256', input))
}

function u32(n: number): Bytes {
  return new Uint8Array([
    (n >>> 24) & 255,
    (n >>> 16) & 255,
    (n >>> 8) & 255,
    n & 255,
  ])
}

function random(n: number): Bytes {
  const b = new Uint8Array(n)
  crypto.getRandomValues(b)
  return b
}

/** ECDSA raw r‖s to DER, as authenticators send it. */
function der(raw: Uint8Array): Uint8Array {
  const int = (x: Uint8Array) => {
    let i = 0
    while (i < x.length - 1 && x[i] === 0) i++
    let v = x.slice(i)
    if (v[0]! & 0x80) v = isoUint8Array.concat([new Uint8Array([0]), v])
    return isoUint8Array.concat([new Uint8Array([0x02, v.length]), v])
  }
  const body = isoUint8Array.concat([int(raw.slice(0, 32)), int(raw.slice(32))])
  return isoUint8Array.concat([new Uint8Array([0x30, body.length]), body])
}

export type CreateOptions = {
  challenge: string
  origin: string
  rpId: string
  userHandle: string
  /** Overrides for one test each. */
  clientChallenge?: string
  clientOrigin?: string
  clientRpId?: string
  type?: string
  userVerified?: boolean
  credentialId?: Uint8Array
  /** Another credential's key (a forged registration). */
  keys?: CryptoKeyPair
  /** Report a public key whose point is not on the curve (Y changed). */
  offCurve?: boolean
}

export async function createCredential(
  o: CreateOptions
): Promise<{ credential: SoftCredential; response: RegistrationResponseJSON }> {
  const keys =
    o.keys ??
    ((await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    )) as CryptoKeyPair)
  const rawPub = new Uint8Array(
    await crypto.subtle.exportKey('raw', keys.publicKey)
  )
  if (o.offCurve) rawPub[64] = rawPub[64]! ^ 1
  const cose = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, rawPub.slice(1, 33)],
      [-3, rawPub.slice(33, 65)],
    ])
  )
  const credId = bytes(o.credentialId ?? random(16))
  const flags = UP | (o.userVerified === false ? 0 : UV) | BE | BS | AT
  const authData = bytes(
    isoUint8Array.concat([
      await sha256(o.clientRpId ?? o.rpId),
      new Uint8Array([flags]),
      u32(0),
      new Uint8Array(16),
      new Uint8Array([credId.length >> 8, credId.length & 255]),
      credId,
      cose,
    ])
  )
  const attestationObject = bytes(
    isoCBOR.encode(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ]) as never
    )
  )
  const clientData = JSON.stringify({
    type: o.type ?? 'webauthn.create',
    challenge: o.clientChallenge ?? o.challenge,
    origin: o.clientOrigin ?? o.origin,
    crossOrigin: false,
  })
  const id = isoBase64URL.fromBuffer(credId)
  return {
    credential: { id, keys, counter: 0, userHandle: o.userHandle },
    response: {
      id,
      rawId: id,
      type: 'public-key',
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
      response: {
        clientDataJSON: isoBase64URL.fromUTF8String(clientData),
        attestationObject: isoBase64URL.fromBuffer(attestationObject),
        transports: ['internal', 'hybrid'],
        publicKey: isoBase64URL.fromBuffer(rawPub),
        publicKeyAlgorithm: -7,
        authenticatorData: isoBase64URL.fromBuffer(authData),
      },
    },
  }
}

export type GetOptions = {
  challenge: string
  origin: string
  rpId: string
  clientChallenge?: string
  clientOrigin?: string
  clientRpId?: string
  userVerified?: boolean
  /** Sign with another key (a wrong or stolen id). */
  signWith?: CryptoKeyPair
  /** Change the signed bytes after signing. */
  tamper?: boolean
  counter?: number
  userHandle?: string
}

export async function getAssertion(
  credential: SoftCredential,
  o: GetOptions
): Promise<AuthenticationResponseJSON> {
  const counter = o.counter ?? credential.counter
  const flags = UP | (o.userVerified === false ? 0 : UV) | BE | BS
  const authData = bytes(
    isoUint8Array.concat([
      await sha256(o.clientRpId ?? o.rpId),
      new Uint8Array([flags]),
      u32(counter),
    ])
  )
  const clientData = JSON.stringify({
    type: 'webauthn.get',
    challenge: o.clientChallenge ?? o.challenge,
    origin: o.clientOrigin ?? o.origin,
    crossOrigin: false,
  })
  const signed = bytes(
    isoUint8Array.concat([authData, await sha256(clientData)])
  )
  const raw = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      (o.signWith ?? credential.keys).privateKey,
      signed
    )
  )
  if (o.tamper) authData[authData.length - 1]! ^= 1
  return {
    id: credential.id,
    rawId: credential.id,
    type: 'public-key',
    clientExtensionResults: {},
    authenticatorAttachment: 'platform',
    response: {
      clientDataJSON: isoBase64URL.fromUTF8String(clientData),
      authenticatorData: isoBase64URL.fromBuffer(authData),
      signature: isoBase64URL.fromBuffer(bytes(der(raw))),
      userHandle: o.userHandle ?? credential.userHandle,
    },
  }
}
