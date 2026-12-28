/**
 * What a passkey may sign: the check every passkey approval runs before it
 * calls WebAuthn.
 *
 * A passkey's system sheet shows the site and "Sign in", never the call, so
 * the person cannot see what the signature authorizes. This check stands in
 * for their eyes. It decodes the Soroban authorization entry the server
 * prepared and refuses it unless it is exactly the call the person asked for:
 * - the build's contract ids and network;
 * - the person's own account;
 * - the amount on the button;
 * - this browser's device key;
 * - for an article's registration, the article and the content hash the page
 *   computed itself from the text it shows, with no shares to anyone else.
 * It then computes the digest the passkey signs from the entry and the
 * build's network, never taking a digest from the server.
 *
 * Rules:
 * - An allowlist of exact call shapes, never a denylist.
 * - Anything it cannot decode, or any type it does not expect, is refused.
 * - The expected values come from what the page showed and from the build,
 *   never from the server's answer that carries the entry.
 * - Synchronous, so the system sheet still opens from the tap.
 *
 * Its limit: it bounds a compromised backend while the page is ours. It does
 * nothing if the page itself is replaced.
 *
 * No Stellar SDK: a small strict XDR reader for these structures only, so
 * the check loads with the passkey signer and never in a first load.
 */
import { sha256 } from '@noble/hashes/sha2'

/** The calls a passkey may approve, with the values the page showed. */
export type ExpectedCall =
  | {
      call: 'open_session'
      /** Stroops; 0 opens with no deposit. */
      amount: bigint
      key: ExpectedKey
    }
  | { call: 'deposit'; amount: bigint }
  | { call: 'register_key'; key: ExpectedKey }
  | { call: 'revoke_key'; keyId: number }
  | {
      call: 'register_article'
      /** `article_ref`, 32 bytes hex, computed by the page from the article id. */
      articleRef: string
      /**
       * `content_hash`, 32 bytes hex, computed by the page from the article
       * it shows (the server's own canonical function), never taken from the
       * server's answer.
       */
      contentHash: string
      /** `arweave_id`, 32 bytes hex, or null when none is anchored. */
      arweaveId: string | null
    }
  | {
      call: 'add_context_rule'
      /** Short human label stored on the rule (1..=20 UTF-8 bytes). */
      name: string
      /** The build's pinned WebAuthn verifier contract (C…). */
      verifierContractId: string
      /** Raw 65-byte uncompressed P-256 public key || credentialId bytes, hex. */
      signerKey: string
    }
  | {
      call: 'remove_context_rule'
      /** Target rule ID on the holder's own account contract. */
      ruleId: number
    }
  | {
      call: 'update_context_rule_valid_until'
      /** Target rule ID on the holder's own account contract (hostile-policy fallback). */
      ruleId: number
      /** Explicit finite ledger expiry (never void/unlimited). */
      validUntil: number
    }

export type ExpectedKey = {
  /** This browser's device key, 32 bytes hex. */
  publicKey: string
  /** The cap shown to the person, in stroops. */
  spendLimit: bigint
  /** The latest expiry ledger the page allows (the date it showed). */
  maxValidUntil: number
}

/** Fixed by the build, never by a server answer. */
export type BuildChain = {
  networkPassphrase: string
  /** The balance contract (Tab), C… */
  tabContractId: string
  /** The token the balance holds (the native asset's contract), C… */
  tokenContractId: string
  /** The article registry (Core), C…; needed only for `register_article`. */
  coreContractId?: string
}

export type EntryCheck =
  | {
      ok: true
      /**
       * The entry's signature payload: sha256 of its `HashIdPreimage` on the
       * build's network. The account's own digest is built on it
       * (`lib/passkey/approve.ts`).
       */
      digest: Uint8Array
      /** Invocations the entry authorizes (root and nested), one rule id each. */
      contexts: number
      /** The entry's own bytes, to rebuild it signed. */
      parts: EntryParts
      /** The entry's nonce and the expiry the digest covers. */
      nonce: bigint
      signatureExpirationLedger: number
      credentials: 'address' | 'addressV2'
    }
  | { ok: false; code: EntryRefusal }

/** The pieces of an accepted entry, as they were read. */
export type EntryParts = {
  /** 1 = address, 2 = address V2. */
  credentialsType: 1 | 2
  addressRaw: Uint8Array
  nonceRaw: Uint8Array
  rootRaw: Uint8Array
}

export type EntryRefusal =
  | 'ENTRY_UNREADABLE'
  | 'ENTRY_CREDENTIALS'
  | 'ENTRY_ACCOUNT'
  | 'ENTRY_SIGNED'
  | 'ENTRY_CONTRACT'
  | 'ENTRY_FUNCTION'
  | 'ENTRY_ARGUMENTS'
  | 'ENTRY_SUBCALLS'
  | 'ENTRY_EXPIRY'

/** What the person is told on any refusal; the code goes to the log. */
export const ENTRY_REFUSED_MESSAGE = 'Nothing was approved.'

/**
 * Checks one entry to sign. `account` is the person's own passkey account
 * (C…), as the signed-in page knows it. `expiration` is the ledger up to
 * which the signature will be valid, as prepared, and bounded by
 * `maxExpiration`, which the signer computes from the page's own ledger
 * reading (`lib/passkey/approve.ts`). A bound that is not a positive
 * integer (a missing clock gives NaN) refuses the entry.
 */
export function checkEntryToSign(
  entryBase64: string,
  expected: ExpectedCall,
  account: string,
  chain: BuildChain,
  expiration: number,
  maxExpiration: number
): EntryCheck {
  let r: Reader
  let entry: Entry
  try {
    r = new Reader(fromBase64(entryBase64))
    entry = readEntry(r)
    r.end()
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, code: error.code }
    return { ok: false, code: 'ENTRY_UNREADABLE' }
  }
  try {
    const reader = contractBytes(account)
    const tab = contractBytes(chain.tabContractId)
    const token = contractBytes(chain.tokenContractId)
    if (!equal(entry.address, reader)) refuse('ENTRY_ACCOUNT')
    if (!entry.unsigned) refuse('ENTRY_SIGNED')
    if (expected.call === 'register_article') {
      if (!chain.coreContractId) refuse('ENTRY_CONTRACT')
      matchRegistration(
        entry.root,
        expected,
        reader,
        contractBytes(chain.coreContractId)
      )
    } else if (
      expected.call === 'add_context_rule' ||
      expected.call === 'remove_context_rule' ||
      expected.call === 'update_context_rule_valid_until'
    ) {
      matchAccountRuleCall(entry.root, expected, reader)
    } else {
      matchCall(entry.root, expected, reader, tab, token)
    }
    if (
      !Number.isInteger(maxExpiration) ||
      maxExpiration <= 0 ||
      !Number.isInteger(expiration) ||
      expiration <= 0 ||
      expiration > maxExpiration ||
      expiration > 0xffffffff
    ) {
      refuse('ENTRY_EXPIRY')
    }
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, code: error.code }
    return { ok: false, code: 'ENTRY_UNREADABLE' }
  }
  return {
    ok: true,
    digest: authDigest(entry, chain.networkPassphrase, expiration),
    contexts: countInvocations(entry.root),
    parts: {
      credentialsType: entry.credentials === 'addressV2' ? 2 : 1,
      addressRaw: entry.addressRaw,
      nonceRaw: entry.nonceRaw,
      rootRaw: entry.rootRaw,
    },
    nonce: entry.nonce,
    signatureExpirationLedger: expiration,
    credentials: entry.credentials,
  }
}

function countInvocations(i: Invocation): number {
  return 1 + i.subs.reduce((n, s) => n + countInvocations(s), 0)
}

// ----- The allowlist -----

const ADDRESS_ARG = 18
const I128_ARG = 10
const U32_ARG = 3
const BYTES_ARG = 13
const STRING_ARG = 14
const SYMBOL_ARG = 15
const VOID_ARG = 1
const VEC_ARG = 16
const MAP_ARG = 17

/**
 * An article's registration for tips: exactly the article and content the
 * page computed, the person as author, the anchored Arweave id or none, and
 * no shares to anyone. It moves no money and calls nothing else.
 */
function matchRegistration(
  root: Invocation,
  expected: Extract<ExpectedCall, { call: 'register_article' }>,
  author: Uint8Array,
  core: Uint8Array
): void {
  if (!equal(root.contract, core)) refuse('ENTRY_CONTRACT')
  if (root.fn !== 'register_article') refuse('ENTRY_FUNCTION')
  const a = root.args
  const want = (cond: boolean) => {
    if (!cond) refuse('ENTRY_ARGUMENTS')
  }
  want(a.length === 5)
  want(isAddress(a[0], author))
  want(isBytes32(a[1], expected.articleRef))
  want(isBytes32(a[2], expected.contentHash))
  want(
    expected.arweaveId === null
      ? a[3]?.type === VOID_ARG
      : isBytes32(a[3], expected.arweaveId)
  )
  want(a[4]?.type === VEC_ARG && a[4].items.length === 0)
  if (root.subs.length !== 0) refuse('ENTRY_SUBCALLS')
}

type AccountRuleExpected = Extract<
  ExpectedCall,
  {
    call:
      | 'add_context_rule'
      | 'remove_context_rule'
      | 'update_context_rule_valid_until'
  }
>

/**
 * Design 1 backup/recovery calls on the holder's own account contract (`W`):
 * - `add_context_rule`: `Default`, exact name, no expiry (`void`), single
 *   `External(verifier, key65 || credId)` signer, empty policy map `{}`.
 * - `remove_context_rule`: exact `u32` rule id.
 * - `update_context_rule_valid_until`: exact `u32` rule id and finite `u32`
 *   expiry ledger (`>= 1`, never `void`).
 * No subcalls are ever permitted. Every other account function (`add_signer`,
 * `remove_signer`, `add_policy`, `remove_policy`, `upgrade`, etc.) is refused.
 */
function matchAccountRuleCall(
  root: Invocation,
  expected: AccountRuleExpected,
  account: Uint8Array
): void {
  if (!equal(root.contract, account)) refuse('ENTRY_CONTRACT')
  if (root.fn !== expected.call) refuse('ENTRY_FUNCTION')
  if (root.subs.length !== 0) refuse('ENTRY_SUBCALLS')
  const a = root.args
  const want = (cond: boolean) => {
    if (!cond) refuse('ENTRY_ARGUMENTS')
  }
  switch (expected.call) {
    case 'add_context_rule': {
      const nameBytes = new TextEncoder().encode(expected.name)
      const signerBytes = fromHex(expected.signerKey)
      const verifierBytes = contractBytes(expected.verifierContractId)
      want(
        nameBytes.length >= 1 &&
          nameBytes.length <= 20 &&
          signerBytes.length >= 65 + 16 &&
          signerBytes.length <= 256 &&
          signerBytes[0] === 4
      )
      want(a.length === 5)
      // arg 0: ContextRuleType::Default => vec[sym "Default"]
      want(
        a[0]?.type === VEC_ARG &&
          a[0].items.length === 1 &&
          a[0].items[0]?.type === SYMBOL_ARG &&
          a[0].items[0].symbol === 'Default'
      )
      // arg 1: name
      want(a[1]?.type === STRING_ARG && a[1].value === expected.name)
      // arg 2: valid_until = None (void)
      want(a[2]?.type === VOID_ARG)
      // arg 3: signers = vec[ vec[sym "External", addr(verifier), bytes(key)] ]
      want(a[3]?.type === VEC_ARG && a[3].items.length === 1)
      const signer = a[3]?.type === VEC_ARG ? a[3].items[0] : undefined
      want(
        signer?.type === VEC_ARG &&
          signer.items.length === 3 &&
          signer.items[0]?.type === SYMBOL_ARG &&
          signer.items[0].symbol === 'External' &&
          isAddress(signer.items[1], verifierBytes) &&
          signer.items[2]?.type === BYTES_ARG &&
          equal(signer.items[2].bytes, signerBytes)
      )
      // arg 4: policies = empty map {}
      want(a[4]?.type === MAP_ARG && a[4].length === 0)
      break
    }
    case 'remove_context_rule': {
      want(
        Number.isInteger(expected.ruleId) &&
          expected.ruleId >= 0 &&
          expected.ruleId <= 0xffffffff
      )
      want(a.length === 1)
      want(a[0]?.type === U32_ARG && a[0].u32 === expected.ruleId)
      break
    }
    case 'update_context_rule_valid_until': {
      want(
        Number.isInteger(expected.ruleId) &&
          expected.ruleId >= 0 &&
          expected.ruleId <= 0xffffffff &&
          Number.isInteger(expected.validUntil) &&
          expected.validUntil >= 1 &&
          expected.validUntil <= 0xffffffff
      )
      want(a.length === 2)
      want(a[0]?.type === U32_ARG && a[0].u32 === expected.ruleId)
      want(a[1]?.type === U32_ARG && a[1].u32 === expected.validUntil)
      break
    }
  }
}

function isBytes32(a: Arg | undefined, hex: string): boolean {
  const want = fromHex(hex)
  return want.length === 32 && a?.type === BYTES_ARG && equal(a.bytes, want)
}

function matchCall(
  root: Invocation,
  expected: Exclude<
    ExpectedCall,
    {
      call:
        | 'register_article'
        | 'add_context_rule'
        | 'remove_context_rule'
        | 'update_context_rule_valid_until'
    }
  >,
  reader: Uint8Array,
  tab: Uint8Array,
  token: Uint8Array
): void {
  if (!equal(root.contract, tab)) refuse('ENTRY_CONTRACT')
  if (root.fn !== expected.call) refuse('ENTRY_FUNCTION')
  const a = root.args
  const want = (cond: boolean) => {
    if (!cond) refuse('ENTRY_ARGUMENTS')
  }
  let moves = BigInt(0)
  switch (expected.call) {
    case 'open_session': {
      want(a.length === 5)
      want(isAddress(a[0], reader))
      want(isI128(a[1], expected.amount))
      matchKey(a[2], a[3], a[4], expected.key)
      moves = expected.amount
      break
    }
    case 'deposit': {
      want(expected.amount > BigInt(0))
      want(a.length === 2)
      want(isAddress(a[0], reader))
      want(isI128(a[1], expected.amount))
      moves = expected.amount
      break
    }
    case 'register_key': {
      want(a.length === 4)
      want(isAddress(a[0], reader))
      matchKey(a[1], a[2], a[3], expected.key)
      break
    }
    case 'revoke_key': {
      want(a.length === 2)
      want(isAddress(a[0], reader))
      want(a[1]?.type === U32_ARG && a[1].u32 === expected.keyId)
      break
    }
    default: {
      // A kind with no rule here is never signed, whatever its arguments.
      const unknown: never = expected
      void unknown
      refuse('ENTRY_FUNCTION')
    }
  }
  // Money moves only as the one transfer from the reader to the balance.
  if (moves === BigInt(0)) {
    if (root.subs.length !== 0) refuse('ENTRY_SUBCALLS')
    return
  }
  if (root.subs.length !== 1) refuse('ENTRY_SUBCALLS')
  const t = root.subs[0]!
  if (
    !equal(t.contract, token) ||
    t.fn !== 'transfer' ||
    t.subs.length !== 0 ||
    t.args.length !== 3 ||
    !isAddress(t.args[0], reader) ||
    !isAddress(t.args[1], tab) ||
    !isI128(t.args[2], moves)
  ) {
    refuse('ENTRY_SUBCALLS')
  }
}

function matchKey(
  pub: Arg | undefined,
  validUntil: Arg | undefined,
  limit: Arg | undefined,
  key: ExpectedKey
) {
  const keyBytes = fromHex(key.publicKey)
  if (
    keyBytes.length !== 32 ||
    pub?.type !== BYTES_ARG ||
    !equal(pub.bytes, keyBytes) ||
    validUntil?.type !== U32_ARG ||
    validUntil.u32 < 1 ||
    validUntil.u32 > key.maxValidUntil ||
    !isI128(limit, key.spendLimit)
  ) {
    refuse('ENTRY_ARGUMENTS')
  }
}

const isAddress = (a: Arg | undefined, bytes: Uint8Array) =>
  a?.type === ADDRESS_ARG && equal(a.contract, bytes)
const isI128 = (a: Arg | undefined, n: bigint) =>
  a?.type === I128_ARG && a.i128 === n

// ----- The digest the passkey signs -----

/**
 * sha256 of the `HashIdPreimage` for this entry: `envelopeTypeSorobanAuthorization`
 * (9) for address credentials, `…WithAddress` (10, CAP-71) for address V2.
 * The network id is the build's; the invocation bytes are the entry's own.
 */
function authDigest(
  entry: Entry,
  passphrase: string,
  expiration: number
): Uint8Array {
  const networkId = sha256(new TextEncoder().encode(passphrase))
  const parts: Uint8Array[] = [
    u32be(entry.credentials === 'addressV2' ? 10 : 9),
    networkId,
    entry.nonceRaw,
    u32be(expiration),
  ]
  if (entry.credentials === 'addressV2') parts.push(entry.addressRaw)
  parts.push(entry.rootRaw)
  return sha256(concat(parts))
}

// ----- A strict XDR reader for these structures only -----

class Refusal extends Error {
  constructor(readonly code: EntryRefusal) {
    super(code)
  }
}
function refuse(code: EntryRefusal): never {
  throw new Refusal(code)
}

type Arg =
  | { type: typeof ADDRESS_ARG; contract: Uint8Array }
  | { type: typeof I128_ARG; i128: bigint }
  | { type: typeof U32_ARG; u32: number }
  | { type: typeof BYTES_ARG; bytes: Uint8Array }
  | { type: typeof STRING_ARG; value: string }
  | { type: typeof SYMBOL_ARG; symbol: string }
  | { type: typeof VOID_ARG }
  | { type: typeof VEC_ARG; items: Arg[] }
  /** Only an empty map (no policies) is ever accepted. */
  | { type: typeof MAP_ARG; length: 0 }

type Invocation = {
  contract: Uint8Array
  fn: string
  args: Arg[]
  subs: Invocation[]
}

type Entry = {
  credentials: 'address' | 'addressV2'
  address: Uint8Array
  addressRaw: Uint8Array
  nonce: bigint
  nonceRaw: Uint8Array
  unsigned: boolean
  root: Invocation
  rootRaw: Uint8Array
}

/** Most nested calls and arguments a supported call can have. */
const MAX_DEPTH = 3
const MAX_ITEMS = 8
const MAX_BYTES = 256
const MAX_STRING_BYTES = 32

class Reader {
  private at = 0
  constructor(private readonly b: Uint8Array) {}
  get pos() {
    return this.at
  }
  slice(from: number) {
    return this.b.slice(from, this.at)
  }
  take(n: number): Uint8Array {
    if (n < 0 || this.at + n > this.b.length) refuse('ENTRY_UNREADABLE')
    const out = this.b.slice(this.at, this.at + n)
    this.at += n
    return out
  }
  u32(): number {
    const v = this.take(4)
    return ((v[0]! << 24) | (v[1]! << 16) | (v[2]! << 8) | v[3]!) >>> 0
  }
  /** A variable-length opaque or string, with its padding (all zero). */
  opaque(max: number): Uint8Array {
    const n = this.u32()
    if (n > max) refuse('ENTRY_UNREADABLE')
    const out = this.take(n)
    const pad = (4 - (n % 4)) % 4
    for (const p of this.take(pad)) if (p !== 0) refuse('ENTRY_UNREADABLE')
    return out
  }
  end() {
    if (this.at !== this.b.length) refuse('ENTRY_UNREADABLE')
  }
}

function readEntry(r: Reader): Entry {
  const kind = r.u32()
  // 1 = address, 2 = address V2. Source-account (0) and delegates (3) are
  // never what a passkey signs here.
  if (kind !== 1 && kind !== 2) refuse('ENTRY_CREDENTIALS')
  const addrStart = r.pos
  const address = readContractAddress(r, 'ENTRY_ACCOUNT')
  const addressRaw = r.slice(addrStart)
  const nonceRaw = r.take(8)
  r.u32() // the server's expiry in the prepared entry: ignored, the signer sets its own from its own ledger reading
  const sigType = r.u32()
  // An entry to sign carries no signature yet (void).
  const unsigned = sigType === 1
  if (!unsigned) refuse('ENTRY_SIGNED')
  const rootStart = r.pos
  const root = readInvocation(r, 0)
  return {
    credentials: kind === 2 ? 'addressV2' : 'address',
    address,
    addressRaw,
    nonce: int64(nonceRaw),
    nonceRaw,
    unsigned,
    root,
    rootRaw: r.slice(rootStart),
  }
}

/** Only contract addresses (C…): every party to these calls is a contract. */
function readContractAddress(r: Reader, code: EntryRefusal): Uint8Array {
  if (r.u32() !== 1) refuse(code)
  return r.take(32)
}

function readInvocation(r: Reader, depth: number): Invocation {
  if (depth >= MAX_DEPTH) refuse('ENTRY_SUBCALLS')
  // 0 = a contract function; creating a contract (1, 2) is never signed here.
  if (r.u32() !== 0) refuse('ENTRY_FUNCTION')
  const contract = readContractAddress(r, 'ENTRY_CONTRACT')
  const fn = new TextDecoder('utf-8', { fatal: true }).decode(r.opaque(32))
  const n = r.u32()
  if (n > MAX_ITEMS) refuse('ENTRY_ARGUMENTS')
  const args: Arg[] = []
  for (let i = 0; i < n; i++) args.push(readArg(r))
  const m = r.u32()
  if (m > MAX_ITEMS) refuse('ENTRY_SUBCALLS')
  const subs: Invocation[] = []
  for (let i = 0; i < m; i++) subs.push(readInvocation(r, depth + 1))
  return { contract, fn, args, subs }
}

function readArg(r: Reader, depth = 0): Arg {
  if (depth >= MAX_DEPTH) return refuse('ENTRY_ARGUMENTS')
  const type = r.u32()
  switch (type) {
    case ADDRESS_ARG:
      return { type, contract: readContractAddress(r, 'ENTRY_ARGUMENTS') }
    case I128_ARG: {
      const hi = int64(r.take(8))
      const lo = uint64(r.take(8))
      return { type, i128: (hi << BigInt(64)) + lo }
    }
    case U32_ARG:
      return { type, u32: r.u32() }
    case BYTES_ARG:
      return { type, bytes: r.opaque(MAX_BYTES) }
    case STRING_ARG:
      return {
        type,
        value: new TextDecoder('utf-8', { fatal: true }).decode(
          r.opaque(MAX_STRING_BYTES)
        ),
      }
    case SYMBOL_ARG:
      return {
        type,
        symbol: new TextDecoder('utf-8', { fatal: true }).decode(
          r.opaque(MAX_STRING_BYTES)
        ),
      }
    case VOID_ARG:
      return { type }
    case VEC_ARG: {
      // SCVec is optional in XDR: present (1) with a length, or absent (0).
      if (r.u32() !== 1) return refuse('ENTRY_ARGUMENTS')
      const len = r.u32()
      if (len > MAX_ITEMS) return refuse('ENTRY_ARGUMENTS')
      const items: Arg[] = []
      for (let i = 0; i < len; i++) items.push(readArg(r, depth + 1))
      return { type, items }
    }
    case MAP_ARG: {
      // SCMap is optional in XDR: present (1) with 0 entries (no policies).
      if (r.u32() !== 1) return refuse('ENTRY_ARGUMENTS')
      if (r.u32() !== 0) return refuse('ENTRY_ARGUMENTS')
      return { type, length: 0 }
    }
    default:
      return refuse('ENTRY_ARGUMENTS')
  }
}

// ----- Bytes -----

function uint64(b: Uint8Array): bigint {
  let v = BigInt(0)
  for (const x of b) v = (v << BigInt(8)) | BigInt(x)
  return v
}
function int64(b: Uint8Array): bigint {
  return BigInt.asIntN(64, uint64(b))
}
export function u32be(n: number): Uint8Array {
  return new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
}
export function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!
  return d === 0
}
export function fromHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) return new Uint8Array(0)
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}
function fromBase64(s: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 !== 0) {
    refuse('ENTRY_UNREADABLE')
  }
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** The 32 bytes of a contract address (C…), with its version and checksum checked. */
export function contractBytes(strkey: string): Uint8Array {
  if (!/^C[A-Z2-7]{55}$/.test(strkey)) refuse('ENTRY_ACCOUNT')
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const ch of strkey) {
    value = (value << 5) | BASE32.indexOf(ch)
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  const raw = new Uint8Array(out)
  // version byte 2 << 3 (contract), 32 bytes, then CRC16-XModem, little endian.
  if (raw.length !== 35 || raw[0] !== 2 << 3) refuse('ENTRY_ACCOUNT')
  const crc = crc16(raw.subarray(0, 33))
  if (raw[33] !== (crc & 255) || raw[34] !== crc >>> 8) refuse('ENTRY_ACCOUNT')
  return raw.slice(1, 33)
}

function crc16(data: Uint8Array): number {
  let crc = 0
  for (const byte of data) {
    crc ^= byte << 8
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
    }
  }
  return crc
}
