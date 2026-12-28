/**
 * A passkey approval of one prepared request: a balance call
 * (`lib/balance/passkeySigner.ts`) or an article's registration
 * (`lib/passkey/turnOnTips.ts`). Every passkey signature of a Stellar
 * authorization goes through `approvePasskeyRequest`.
 *
 * Called from the tap with nothing awaited before it:
 * 1. Checks the entry the server prepared against what the page showed
 *    (`lib/passkey/entryCheck.ts`); anything else is refused before the
 *    system sheet opens: "Nothing was approved."
 * 2. Builds the digest the account checks, from the entry it accepted and
 *    never from any value sent beside it. The account code we deploy
 *    (stellar-accounts 0.8.0) uses the `preimage-v1` scheme: sha256 of the
 *    XDR of `{ account, context_rule_ids, signature_payload }`, one rule id
 *    (0, the default rule) per authorized invocation.
 * 3. Opens WebAuthn `get` with that digest as the challenge, for this
 *    passkey only.
 * 4. Returns the entry signed in the account's format: an `AuthPayload` map
 *    `{ context_rule_ids, signers: { External(verifier, key) →
 *    { authenticator_data, client_data, signature } } }` with the signature
 *    in compact low-S form.
 *
 * No Stellar SDK, and it loads only where a passkey approval can happen,
 * never in a first load. It makes no balance signer: a page that can only
 * register an article never holds one.
 */
import { sha256 } from '@noble/hashes/sha2'
import {
  ENTRY_REFUSED_MESSAGE,
  checkEntryToSign,
  concat,
  contractBytes,
  fromHex,
  u32be,
  type BuildChain,
  type EntryParts,
  type EntryRefusal,
  type ExpectedCall,
} from '@/lib/passkey/entryCheck'
import type { LedgerReading } from '@/lib/passkey/ledgerClock'
import { startPromptSeen } from '@/lib/passkey/promptSeen'
import type {
  PreparedBalanceCall,
  SignedBalanceCall,
} from '@/lib/balance/signer'

export type PasskeyChain = BuildChain & {
  /** The WebAuthn verifier contract the account's signer names (C…). */
  verifierContractId: string
}

export type PasskeySignerOptions = {
  /** The person's own passkey account (C…), as the signed-in page knows it. */
  account: string
  /** The passkey: its credential id (base64url) and raw public key (65 bytes hex). */
  credentialId: string
  publicKey: string
  /**
   * The active passkey's `ContextRule` id on `account` (Design 1). Defaults
   * to rule 0 for original single-passkey accounts.
   */
  ruleId?: number
  /** From the build, never from a server answer. */
  chain: PasskeyChain
  /** What the page showed the person: the one call this approval is for. */
  expected: ExpectedCall
  /**
   * The latest ledger the page read itself from the build's network
   * (`lib/passkey/ledgerClock.ts`), never the server's clock. No fresh
   * reading, no approval.
   */
  ledger: () => LedgerReading | null
  /** WebAuthn; the browser's by default. */
  credentials?: Pick<CredentialsContainer, 'get'>
  now?: () => number
  /** Closes the system sheet when the caller drops the approval. */
  signal?: AbortSignal
}

/** Ledgers past the page's own reading a signature may stay valid (as the sponsor's cap). */
export const MAX_SIGNATURE_LEDGERS = 120
/** A ledger reading older than this is not used for a signature's expiry. */
export const MAX_LEDGER_AGE_MS = 30_000
/**
 * The server's clock may be ahead of the page's reading by at most this many
 * ledgers (about a minute); further ahead, one of them is wrong and nothing is
 * signed. A server clock behind the reading is the ledger when the request was
 * prepared (the sponsor keeps a request for minutes): it only lowers the bound.
 */
export const MAX_CLOCK_DISAGREEMENT = 12
/**
 * A signature must stay valid at least this many ledgers past the page's own
 * reading (about a minute), or it cannot land: the request is prepared again.
 */
export const MIN_SIGNATURE_LEDGERS = 12
/** A request this close to its `maxTime`, or past it, is prepared again. */
export const MIN_REQUEST_TIME_MS = 10_000
/** The default context rule every passkey account has. */
const DEFAULT_RULE = 0

export type PasskeyApprovalCode =
  | EntryRefusal
  | 'ENTRY_SHAPE'
  | 'LEDGER_UNKNOWN'
  | 'LEDGER_DISAGREES'
  | 'REQUEST_STALE'
  | 'PASSKEY_CANCELLED'
  | 'PASSKEY_FAILED'

/** A passkey approval that did not happen. Its message is the person's. */
export class PasskeyApprovalRefused extends Error {
  constructor(readonly code: PasskeyApprovalCode) {
    super(ENTRY_REFUSED_MESSAGE)
    this.name = 'PasskeyApprovalRefused'
  }
}

/**
 * True when the request ran out of time before the prompt: the caller
 * prepares it again and asks nothing of the person. No prompt was opened.
 */
export function isStaleRequest(error: unknown): boolean {
  return (
    error instanceof PasskeyApprovalRefused && error.code === 'REQUEST_STALE'
  )
}

function refused(code: PasskeyApprovalCode): never {
  console.warn(`[passkeyApprove] ${code}`)
  throw new PasskeyApprovalRefused(code)
}

/**
 * What the passkey signer reads of a prepared request: a balance call, or
 * an article's registration (`lib/passkey/turnOnTips.ts`). Nothing else of
 * the server's answer reaches the signature.
 */
export type PasskeyRequest = Pick<
  PreparedBalanceCall,
  'requestId' | 'clock' | 'maxTime' | 'payload'
>

/**
 * The same approval for any request the check has a rule for. Called from
 * the tap with nothing awaited before it; it rejects, never throws.
 */
export function approvePasskeyRequest(
  o: PasskeySignerOptions,
  req: PasskeyRequest
): Promise<SignedBalanceCall> {
  try {
    return approve(o, req)
  } catch (error) {
    return Promise.reject(error)
  }
}

/** Synchronous up to the WebAuthn call. */
function approve(
  o: PasskeySignerOptions,
  req: PasskeyRequest
): Promise<SignedBalanceCall> {
  if (req.payload.kind !== 'auth' || req.payload.entries.length !== 1) {
    refused('ENTRY_SHAPE')
  }
  const toSign = req.payload.entries[0]!
  // The expiry's bound is the lower of the page's own ledger reading and the
  // server's clock: a server, or one RPC answer, that could set it alone could
  // keep one approval valid for months. A server clock far ahead of the
  // reading means one of them is wrong; one behind it is an older prepared
  // request and only lowers the bound. The server's suggested expiry is used
  // only when it is within that bound (lower only shortens the approval).
  const now = (o.now ?? Date.now)()
  const reading = o.ledger()
  if (
    !reading ||
    !Number.isInteger(reading.sequence) ||
    reading.sequence <= 0 ||
    now - reading.readAt > MAX_LEDGER_AGE_MS ||
    reading.readAt > now + 5_000
  ) {
    refused('LEDGER_UNKNOWN')
  }
  const server = req.clock.sequence
  if (
    !Number.isInteger(server) ||
    server <= 0 ||
    server - reading.sequence > MAX_CLOCK_DISAGREEMENT
  ) {
    refused('LEDGER_DISAGREES')
  }
  const maxExpiration =
    Math.min(reading.sequence, server) + MAX_SIGNATURE_LEDGERS
  const checked = checkEntryToSign(
    toSign.b64,
    o.expected,
    o.account,
    o.chain,
    toSign.expiration,
    maxExpiration
  )
  if (!checked.ok) refused(checked.code)
  // A request that cannot land opens no prompt: a signature that expires
  // within about a minute of the page's own reading, or a request at or near
  // the end of its time bounds (the sponsor refuses it after `maxTime`).
  if (
    toSign.expiration < reading.sequence + MIN_SIGNATURE_LEDGERS ||
    !Number.isInteger(req.maxTime) ||
    now >= req.maxTime * 1000 - MIN_REQUEST_TIME_MS
  ) {
    refused('REQUEST_STALE')
  }

  const ruleId = o.ruleId ?? DEFAULT_RULE
  if (!Number.isInteger(ruleId) || ruleId < 0 || ruleId > 0xffffffff) {
    refused('ENTRY_SHAPE')
  }
  // Never let a passkey sign the removal or expiry of its own context rule.
  if (
    (o.expected.call === 'remove_context_rule' ||
      o.expected.call === 'update_context_rule_valid_until') &&
    o.expected.ruleId === ruleId
  ) {
    refused('ENTRY_ARGUMENTS')
  }

  const ruleIds = Array.from({ length: checked.contexts }, () => ruleId)
  const challenge = accountDigest(o.account, ruleIds, checked.digest)
  const credentialId = base64urlBytes(o.credentialId)
  const signerKey = concat([fromHex(o.publicKey), credentialId])
  if (signerKey.length !== 65 + credentialId.length || signerKey[0] !== 4) {
    refused('ENTRY_SHAPE')
  }
  const credentials = o.credentials ?? navigator.credentials
  if (typeof credentials?.get !== 'function') {
    if (o.signal?.aborted) refused('PASSKEY_FAILED')
    const seen = startPromptSeen()
    const onAbort = () => seen.end()
    o.signal?.addEventListener('abort', onAbort, { once: true })
    return seen.wait().then(() => {
      o.signal?.removeEventListener('abort', onAbort)
      seen.end()
      refused('PASSKEY_FAILED')
    })
  }
  // The system sheet opens here, inside the tap.
  const asked = credentials.get({
    publicKey: {
      challenge: challenge as BufferSource,
      allowCredentials: [
        { type: 'public-key', id: credentialId as BufferSource },
      ],
      userVerification: 'required',
      timeout: 120_000,
    },
    ...(o.signal ? { signal: o.signal } : {}),
  })
  const seen = startPromptSeen()
  const onAbort = () => seen.end()
  o.signal?.addEventListener('abort', onAbort, { once: true })
  const stopSeen = () => {
    o.signal?.removeEventListener('abort', onAbort)
    seen.end()
  }
  return asked.then(
    (result) => {
      stopSeen()
      const assertion = result as PublicKeyCredential | null
      const r = assertion?.response as
        | AuthenticatorAssertionResponse
        | undefined
      if (
        !r ||
        assertion?.type !== 'public-key' ||
        assertion.id !== o.credentialId ||
        assertion.rawId?.byteLength !== credentialId.length ||
        !new Uint8Array(assertion.rawId).every(
          (byte, i) => byte === credentialId[i]
        )
      )
        refused('PASSKEY_FAILED')
      const signature = compactLowS(new Uint8Array(r.signature))
      const sigData = webAuthnSigData(
        new Uint8Array(r.authenticatorData),
        new Uint8Array(r.clientDataJSON),
        signature
      )
      const signed = signedEntry(
        checked.parts,
        checked.signatureExpirationLedger,
        authPayload(ruleIds, o.chain.verifierContractId, signerKey, sigData)
      )
      return {
        requestId: req.requestId,
        kind: 'auth' as const,
        signedEntries: [toBase64(signed)],
      }
    },
    (error: unknown) => {
      const fail = (): never => {
        stopSeen()
        const name = (error as { name?: string } | null)?.name
        if (name === 'NotAllowedError' || name === 'AbortError') {
          refused('PASSKEY_CANCELLED')
        }
        if (error instanceof PasskeyApprovalRefused) throw error
        refused('PASSKEY_FAILED')
      }
      if (o.signal?.aborted) fail()
      return seen.wait().then(fail)
    }
  )
}

// ----- The account's digest (preimage-v1) -----

/**
 * sha256 of `AuthDigestPreimage` as the account encodes it: an ScMap with
 * symbol keys in name order, `account` (Address), `context_rule_ids`
 * (Vec<u32>), `signature_payload` (Bytes 32).
 */
export function accountDigest(
  account: string,
  ruleIds: number[],
  signaturePayload: Uint8Array
): Uint8Array {
  return sha256(
    scMap([
      [symbol('account'), contractAddress(account)],
      [symbol('context_rule_ids'), u32Vec(ruleIds)],
      [symbol('signature_payload'), bytes(signaturePayload)],
    ])
  )
}

// ----- The account's signer -----

/**
 * sha256 of the account's constructor arguments built with `verifier`, as
 * lower-case hex: one `External(verifier, publicKey ‖ credentialId)` signer
 * and no policies. It equals the deploy record's `birthConstructorArgsHash`
 * exactly when the account's one signer names that verifier and this
 * passkey, so the page can check the build's verifier against the account
 * before it signs anything. Null for a malformed key, id or verifier.
 */
export function accountBirthHash(
  credentialId: string,
  publicKeyHex: string,
  verifier: string
): string | null {
  try {
    // Not base64url: null, before the parser would log a refusal.
    if (!/^[A-Za-z0-9_-]+$/.test(credentialId) || credentialId.length % 4 === 1)
      return null
    const id = base64urlBytes(credentialId)
    const key = concat([fromHex(publicKeyHex), id])
    if (key.length !== 65 + id.length || key[0] !== 4) return null
    const signer = scVec([
      symbol('External'),
      contractAddress(verifier),
      bytes(key),
    ])
    const args = scVec([scVec([signer]), scMap([])])
    return Array.from(sha256(args), (b) =>
      b.toString(16).padStart(2, '0')
    ).join('')
  } catch {
    return null
  }
}

// ----- The signed entry -----

function webAuthnSigData(
  authenticatorData: Uint8Array,
  clientData: Uint8Array,
  signature: Uint8Array
): Uint8Array {
  return scMap([
    [symbol('authenticator_data'), bytes(authenticatorData)],
    [symbol('client_data'), bytes(clientData)],
    [symbol('signature'), bytes(signature)],
  ])
}

function authPayload(
  ruleIds: number[],
  verifier: string,
  signerKey: Uint8Array,
  sigData: Uint8Array
): Uint8Array {
  const signer = scVec([
    symbol('External'),
    contractAddress(verifier),
    bytes(signerKey),
  ])
  return scMap([
    [symbol('context_rule_ids'), u32Vec(ruleIds)],
    [symbol('signers'), scMap([[signer, bytes(sigData)]])],
  ])
}

/** The accepted entry with its expiry and signature set; nothing else changes. */
function signedEntry(
  parts: EntryParts,
  expiration: number,
  signature: Uint8Array
): Uint8Array {
  return concat([
    u32be(parts.credentialsType),
    parts.addressRaw,
    parts.nonceRaw,
    u32be(expiration),
    signature,
    parts.rootRaw,
  ])
}

// ----- ScVal encoding, for these shapes only -----

const SCV_U32 = 3
const SCV_BYTES = 13
const SCV_SYMBOL = 15
const SCV_VEC = 16
const SCV_MAP = 17
const SCV_ADDRESS = 18

function opaque(b: Uint8Array): Uint8Array {
  const pad = (4 - (b.length % 4)) % 4
  return concat([u32be(b.length), b, new Uint8Array(pad)])
}
function symbol(s: string): Uint8Array {
  return concat([u32be(SCV_SYMBOL), opaque(new TextEncoder().encode(s))])
}
function bytes(b: Uint8Array): Uint8Array {
  return concat([u32be(SCV_BYTES), opaque(b)])
}
function contractAddress(c: string): Uint8Array {
  return concat([u32be(SCV_ADDRESS), u32be(1), contractBytes(c)])
}
function u32Vec(ns: number[]): Uint8Array {
  return scVec(ns.map((n) => concat([u32be(SCV_U32), u32be(n)])))
}
function scVec(items: Uint8Array[]): Uint8Array {
  // ScVec is optional in ScVal: 1 = present.
  return concat([u32be(SCV_VEC), u32be(1), u32be(items.length), ...items])
}
function scMap(entries: [Uint8Array, Uint8Array][]): Uint8Array {
  return concat([
    u32be(SCV_MAP),
    u32be(1),
    u32be(entries.length),
    ...entries.flatMap(([k, v]) => [k, v]),
  ])
}

// ----- Signature -----

const P256_N = BigInt(
  '0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'
)

/** A DER ECDSA signature as r ‖ s, 32 bytes each, with s in low-S form. */
export function compactLowS(der: Uint8Array): Uint8Array {
  const bad = () => refused('PASSKEY_FAILED')
  if (der.length < 8 || der[0] !== 0x30 || der[1] !== der.length - 2) bad()
  if (der[2] !== 0x02) bad()
  const rLen = der[3]!
  if (rLen < 1 || rLen > 33 || 4 + rLen + 2 > der.length) bad()
  const sAt = 4 + rLen
  if (der[sAt] !== 0x02) bad()
  const sLen = der[sAt + 1]!
  if (sLen < 1 || sLen > 33 || sAt + 2 + sLen !== der.length) bad()
  const r = toBig(der.subarray(4, 4 + rLen))
  let s = toBig(der.subarray(sAt + 2))
  if (r < BigInt(1) || r >= P256_N || s < BigInt(1) || s >= P256_N) bad()
  if (s > P256_N / BigInt(2)) s = P256_N - s
  return concat([fromBig(r), fromBig(s)])
}
function toBig(b: Uint8Array): bigint {
  let v = BigInt(0)
  for (const x of b) v = (v << BigInt(8)) | BigInt(x)
  return v
}
function fromBig(v: bigint): Uint8Array {
  return fromHex(v.toString(16).padStart(64, '0'))
}

// ----- Base64 -----

function base64urlBytes(s: string): Uint8Array {
  // A length of 1 mod 4 is never base64url; atob would throw its own error.
  if (!/^[A-Za-z0-9_-]+$/.test(s) || s.length % 4 === 1) refused('ENTRY_SHAPE')
  const b64 =
    s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)
  let bin: string
  try {
    bin = atob(b64)
  } catch {
    refused('ENTRY_SHAPE')
  }
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}
function toBase64(b: Uint8Array): string {
  let bin = ''
  for (const x of b) bin += String.fromCharCode(x)
  return btoa(bin)
}
