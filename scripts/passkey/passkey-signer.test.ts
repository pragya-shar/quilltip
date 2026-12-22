/**
 * The one passkey BalanceSigner (lib/balance/passkeySigner.ts):
 * - the system sheet opens inside approve(), before any await;
 * - its challenge is the account's preimage-v1 digest of the entry the check
 *   accepted, never a value sent beside the entry;
 * - the signed entry is the account kit's format, and its signature verifies
 *   under the passkey's key;
 * - a refused entry opens no sheet.
 * A real P-256 key stands in for the authenticator. On-chain verification by
 * the account's verifier is not run here.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  Address,
  Networks,
  StrKey,
  hash,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  MAX_SIGNATURE_LEDGERS,
  PasskeyApprovalRefused,
  compactLowS,
  MAX_CLOCK_DISAGREEMENT,
  MAX_LEDGER_AGE_MS,
  MIN_REQUEST_TIME_MS,
  MIN_SIGNATURE_LEDGERS,
  createPasskeyBalanceSigner,
  isStaleRequest,
  type PasskeyChain,
  type PasskeySignerOptions,
} from '../../lib/balance/passkeySigner'
import type { PreparedBalanceCall } from '../../lib/balance/signer'
import { balanceCallArgs, contractFn } from '../../convex/lib/sponsor/policy'

const c = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
const TAB = c(21)
const TOKEN = c(22)
const READER = c(7)
const VERIFIER = c(30)
const DEVICE = 'ab'.repeat(32)
const AMOUNT = BigInt(41_000_000)
const UNTIL = 6_100_000
const SEQ = 5_000_000
/**
 * The page's clock in every test: the signer's `now` and every ledger
 * reading use this one value, never the real clock, so an age at a
 * millisecond edge is exact.
 */
const NOW = 1_800_000_000_000
const EXPIRY = SEQ + 100
const NONCE = BigInt(77)
const CRED = Buffer.alloc(16, 5)
const chain: PasskeyChain = {
  networkPassphrase: Networks.TESTNET,
  tabContractId: TAB,
  tokenContractId: TOKEN,
  verifierContractId: VERIFIER,
}
const expected = {
  call: 'open_session' as const,
  amount: AMOUNT,
  key: { publicKey: DEVICE, spendLimit: AMOUNT, maxValidUntil: UNTIL },
}

function inv(
  fn: xdr.SorobanAuthorizedFunction,
  subs: xdr.SorobanAuthorizedInvocation[] = []
) {
  return new xdr.SorobanAuthorizedInvocation({
    function: fn,
    subInvocations: subs,
  } as never)
}

function preparedEntry(
  amount = AMOUNT,
  v1 = false
): xdr.SorobanAuthorizationEntry {
  const b = balanceCallArgs({
    call: 'open_session',
    tabContractId: TAB,
    tokenContractId: TOKEN,
    reader: READER,
    amount,
    key: { publicKey: DEVICE, validUntil: UNTIL, spendLimit: AMOUNT },
    keyId: null,
  })
  const root = inv(contractFn(TAB, b.function, b.args), [
    inv(
      contractFn(TOKEN, 'transfer', [
        new Address(READER).toScVal(),
        new Address(TAB).toScVal(),
        nativeToScVal(amount, { type: 'i128' }),
      ])
    ),
  ])
  const C = xdr.SorobanCredentials as unknown as Record<
    string,
    (c: unknown) => xdr.SorobanCredentials
  >
  return new xdr.SorobanAuthorizationEntry({
    credentials: (v1
      ? C.sorobanCredentialsAddress!
      : C.sorobanCredentialsAddressV2!)(
      new xdr.SorobanAddressCredentials({
        address: new Address(READER).toScAddress(),
        nonce: NONCE,
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      } as never)
    ),
    rootInvocation: root,
  } as never)
}

function request(
  entries: { b64: string; expiration?: number; extra?: object }[]
): PreparedBalanceCall {
  return {
    requestId: 'r1',
    call: 'open_session',
    contractId: TAB,
    amount: AMOUNT.toString(),
    key: {
      publicKey: DEVICE,
      validUntil: UNTIL,
      spendLimit: AMOUNT.toString(),
    },
    clock: { sequence: SEQ, closedAt: 0 },
    fee: { stroops: '100', paidBy: 'quilltip' },
    // Unix seconds; the sponsor keeps a request for five minutes.
    maxTime: NOW / 1000 + 300,
    payload: {
      kind: 'auth',
      entries: entries.map((e) => ({
        b64: e.b64,
        contexts: 2,
        expiration: e.expiration ?? EXPIRY,
        ...e.extra,
      })),
    },
  }
}

/** The kit's preimage-v1 digest, built with the SDK. */
function kitDigest(entry: xdr.SorobanAuthorizationEntry, v1 = false): Buffer {
  const P = xdr.HashIdPreimage as unknown as Record<
    string,
    (x: unknown) => xdr.HashIdPreimage
  >
  const X = xdr as unknown as Record<string, new (x: unknown) => unknown>
  const fields = {
    networkId: hash(Buffer.from(Networks.TESTNET)),
    nonce: NONCE,
    signatureExpirationLedger: EXPIRY,
    invocation: entry.rootInvocation,
  }
  const pre = v1
    ? P.envelopeTypeSorobanAuthorization!(
        new X.HashIdPreimageSorobanAuthorization!(fields)
      )
    : P.envelopeTypeSorobanAuthorizationWithAddress!(
        new X.HashIdPreimageSorobanAuthorizationWithAddress!({
          ...fields,
          address: new Address(READER).toScAddress(),
        })
      )
  const payload = hash(Buffer.from(pre.toXDR()))
  const map = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('account'),
      val: new Address(READER).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('context_rule_ids'),
      val: xdr.ScVal.scvVec([xdr.ScVal.scvU32(0), xdr.ScVal.scvU32(0)]),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('signature_payload'),
      val: xdr.ScVal.scvBytes(payload),
    }),
  ])
  return Buffer.from(hash(Buffer.from(map.toXDR())))
}

async function authenticator(returnedId = CRED) {
  const keys = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair
  const publicKey = Buffer.from(
    await crypto.subtle.exportKey('raw', keys.publicKey)
  ).toString('hex')
  const calls: CredentialRequestOptions[] = []
  const authData = Buffer.concat([
    Buffer.from(hash(Buffer.from('localhost'))),
    Buffer.from([0x05]),
    Buffer.alloc(4),
  ])
  const get = vi.fn(async (options: CredentialRequestOptions) => {
    calls.push(options)
    const challenge = Buffer.from(
      options.publicKey!.challenge as Uint8Array
    ).toString('base64url')
    const clientData = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge,
        origin: 'http://localhost',
      })
    )
    const signed = Buffer.concat([authData, hash(clientData)])
    const raw = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        keys.privateKey,
        signed
      )
    )
    return {
      id: returnedId.toString('base64url'),
      rawId: Uint8Array.from(returnedId).buffer,
      type: 'public-key',
      response: {
        authenticatorData: authData.buffer.slice(
          authData.byteOffset,
          authData.byteOffset + authData.length
        ),
        clientDataJSON: clientData.buffer.slice(
          clientData.byteOffset,
          clientData.byteOffset + clientData.length
        ),
        signature: der(raw).buffer,
      },
    } as unknown as Credential
  })
  return {
    keys,
    publicKey,
    get,
    calls,
    authData,
    useRequestedId: () => {
      returnedId = CRED
    },
  }
}

/** r ‖ s as DER, the form an authenticator returns. */
function der(raw: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let v = b
    while (v.length > 1 && v[0] === 0 && !(v[1]! & 0x80)) v = v.subarray(1)
    if (v[0]! & 0x80) v = Buffer.concat([Buffer.from([0]), v])
    return Buffer.concat([Buffer.from([0x02, v.length]), v])
  }
  const body = Buffer.concat([int(raw.subarray(0, 32)), int(raw.subarray(32))])
  return new Uint8Array(Buffer.concat([Buffer.from([0x30, body.length]), body]))
}

/** The page's own ledger reading: the network's latest ledger, read now. */
const ownLedger = () => ({ sequence: SEQ, readAt: NOW })

function signer(
  a: Awaited<ReturnType<typeof authenticator>>,
  over: Partial<PasskeySignerOptions> = {}
) {
  return createPasskeyBalanceSigner({
    account: READER,
    credentialId: CRED.toString('base64url'),
    publicKey: a.publicKey,
    chain,
    expected,
    ledger: ownLedger,
    credentials: { get: a.get } as unknown as CredentialsContainer,
    now: () => NOW,
    ...over,
  })
}

describe('the passkey BalanceSigner', () => {
  it('opens the sheet inside approve, with the account digest of the accepted entry', async () => {
    const a = await authenticator()
    const entry = preparedEntry()
    const pending = signer(a).approve(request([{ b64: entry.toXDR('base64') }]))
    // Synchronously, before anything of ours was awaited.
    expect(a.get).toHaveBeenCalledTimes(1)
    const options = a.calls[0]!.publicKey!
    expect(Buffer.from(options.challenge as Uint8Array).toString('hex')).toBe(
      kitDigest(entry).toString('hex')
    )
    expect(options.userVerification).toBe('required')
    expect(
      Buffer.from(options.allowCredentials![0]!.id as Uint8Array).equals(CRED)
    ).toBe(true)
    await pending
  })

  it('refuses a different credential returned by the sheet', async () => {
    const a = await authenticator(Buffer.alloc(CRED.length, 6))
    const outcome = await signer(a)
      .approve(request([{ b64: preparedEntry().toXDR('base64') }]))
      .then(
        () => 'approved',
        (error: unknown) =>
          error instanceof PasskeyApprovalRefused
            ? error.code
            : 'unexpected error'
      )
    expect(a.get).toHaveBeenCalledTimes(1)
    expect(outcome).toBe('PASSKEY_FAILED')
    a.useRequestedId()
    await signer(a).approve(request([{ b64: preparedEntry().toXDR('base64') }]))
    expect(a.get).toHaveBeenCalledTimes(2)
  })

  it('ignores a digest the server sends beside the entry', async () => {
    const a = await authenticator()
    const entry = preparedEntry()
    await signer(a).approve(
      request([
        {
          b64: entry.toXDR('base64'),
          extra: {
            digest: 'ff'.repeat(32),
            challenge: 'ff'.repeat(32),
            hash: 'ff'.repeat(32),
          },
        },
      ])
    )
    expect(
      Buffer.from(a.calls[0]!.publicKey!.challenge as Uint8Array).toString(
        'hex'
      )
    ).toBe(kitDigest(entry).toString('hex'))
  })

  it('returns the entry signed in the account format, with a signature that verifies', async () => {
    const a = await authenticator()
    const entry = preparedEntry()
    const out = await signer(a).approve(
      request([{ b64: entry.toXDR('base64') }])
    )
    expect(out.kind).toBe('auth')
    if (out.kind !== 'auth') return
    expect(out.requestId).toBe('r1')
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(
      out.signedEntries[0]!,
      'base64'
    )
    // Nothing but the expiry and the signature changed.
    expect(signed.rootInvocation.toXDR('base64')).toBe(
      entry.rootInvocation.toXDR('base64')
    )
    const creds = signed.credentials as unknown as {
      type: string
      value: xdr.SorobanAddressCredentials
    }
    expect(creds.type).toBe('sorobanCredentialsAddressV2')
    expect(String(creds.value.nonce)).toBe(String(NONCE))
    expect(Number(creds.value.signatureExpirationLedger)).toBe(EXPIRY)
    // AuthPayload { context_rule_ids: [0, 0], signers: { External(verifier, key ‖ id) → sig data } }
    const expectedSigner = xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol('External'),
      new Address(VERIFIER).toScVal(),
      xdr.ScVal.scvBytes(
        Buffer.concat([Buffer.from(a.publicKey, 'hex'), CRED])
      ),
    ])
    const payload = creds.value.signature as unknown as {
      type: string
      value: { key: xdr.ScVal; val: xdr.ScVal }[]
    }
    expect(payload.type).toBe('scvMap')
    const [ids, signers] = payload.value
    expect(ids!.key.toXDR('base64')).toBe(
      xdr.ScVal.scvSymbol('context_rule_ids').toXDR('base64')
    )
    expect(ids!.val.toXDR('base64')).toBe(
      xdr.ScVal.scvVec([xdr.ScVal.scvU32(0), xdr.ScVal.scvU32(0)]).toXDR(
        'base64'
      )
    )
    expect(signers!.key.toXDR('base64')).toBe(
      xdr.ScVal.scvSymbol('signers').toXDR('base64')
    )
    const signerMap = (
      signers!.val as unknown as {
        value: { key: xdr.ScVal; val: xdr.ScVal }[]
      }
    ).value
    expect(signerMap).toHaveLength(1)
    expect(signerMap[0]!.key.toXDR('base64')).toBe(
      expectedSigner.toXDR('base64')
    )
    const sigBytes = Buffer.from(
      (signerMap[0]!.val as unknown as { value: { value: Uint8Array } }).value
        .value ?? (signerMap[0]!.val as unknown as { value: Uint8Array }).value
    )
    const sigData = xdr.ScVal.fromXDR(sigBytes) as unknown as {
      value: {
        key: xdr.ScVal
        val: { value: { value?: Uint8Array } | Uint8Array }
      }[]
    }
    const field = (i: number) => {
      const v = sigData.value[i]!.val.value as
        | { value?: Uint8Array }
        | Uint8Array
      return Buffer.from(
        (v as { value?: Uint8Array }).value ?? (v as Uint8Array)
      )
    }
    expect(
      sigData.value.map((e) =>
        String((e.key as unknown as { value: unknown }).value)
      )
    ).toEqual(['authenticator_data', 'client_data', 'signature'])
    const authenticatorData = field(0)
    const clientData = field(1)
    const sig = field(2)
    expect(authenticatorData.equals(a.authData)).toBe(true)
    expect(sig.length).toBe(64)
    // Low-S, and it verifies under the passkey's key over authData ‖ sha256(clientData).
    const s = BigInt('0x' + sig.subarray(32).toString('hex'))
    const n = BigInt(
      '0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'
    )
    expect(s <= n / BigInt(2)).toBe(true)
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      a.keys.publicKey,
      sig,
      Buffer.concat([authenticatorData, hash(clientData)])
    )
    expect(ok).toBe(true)
  })

  it('opens no sheet for an entry that is not the call the page showed', async () => {
    const a = await authenticator()
    const more = preparedEntry(AMOUNT + BigInt(1))
    const r = await signer(a)
      .approve(request([{ b64: more.toXDR('base64') }]))
      .catch((e: unknown) => e)
    expect(r).toBeInstanceOf(PasskeyApprovalRefused)
    expect((r as PasskeyApprovalRefused).code).toBe('ENTRY_ARGUMENTS')
    expect((r as Error).message).toBe('Nothing was approved.')
    expect(a.get).not.toHaveBeenCalled()
  })

  it('refuses two entries, a transaction payload, and an expiry past the prepared clock', async () => {
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    const two = await signer(a)
      .approve(request([{ b64 }, { b64 }]))
      .catch((e) => e)
    expect((two as PasskeyApprovalRefused).code).toBe('ENTRY_SHAPE')
    const tx = await signer(a)
      .approve({
        ...request([{ b64 }]),
        payload: { kind: 'tx', xdr: '', hash: '' },
      })
      .catch((e) => e)
    expect((tx as PasskeyApprovalRefused).code).toBe('ENTRY_SHAPE')
    const late = await signer(a)
      .approve(request([{ b64, expiration: SEQ + MAX_SIGNATURE_LEDGERS + 1 }]))
      .catch((e) => e)
    expect((late as PasskeyApprovalRefused).code).toBe('ENTRY_EXPIRY')
    expect(a.get).not.toHaveBeenCalled()
  })

  it("refuses a server clock ahead of the page's ledger, missing, or not a ledger", async () => {
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    // A backend that sets its clock far ahead to keep an approval for months.
    const far = 4_294_000_000
    for (const sequence of [
      far,
      SEQ + MAX_CLOCK_DISAGREEMENT + 1,
      undefined,
      Number.NaN,
      0,
      -5,
      SEQ + 0.5,
    ]) {
      const r = await signer(a)
        .approve({
          ...request([{ b64, expiration: EXPIRY }]),
          clock: { sequence: sequence as number, closedAt: 0 },
        })
        .catch((e) => e)
      expect(r).toBeInstanceOf(PasskeyApprovalRefused)
      expect((r as PasskeyApprovalRefused).code).toBe('LEDGER_DISAGREES')
    }
    // And one RPC answer far ahead cannot extend it alone either: the lower
    // clock, the server's, sets the bound.
    const pinned = await signer(a, {
      ledger: () => ({ sequence: far, readAt: NOW }),
    })
      .approve(request([{ b64, expiration: far + 100 }]))
      .catch((e) => e)
    expect((pinned as PasskeyApprovalRefused).code).toBe('ENTRY_EXPIRY')
    expect(a.get).not.toHaveBeenCalled()
  })

  it('refuses a request with no server clock at all, with no prompt', async () => {
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    const r = await signer(a)
      .approve({
        ...request([{ b64, expiration: 4_294_967_295 }]),
        clock: {},
      } as unknown as PreparedBalanceCall)
      .catch((e) => e)
    expect((r as PasskeyApprovalRefused).code).toBe('LEDGER_DISAGREES')
    expect(a.get).not.toHaveBeenCalled()
  })

  it('signs at the edge of the disagreement limit', async () => {
    expect(MAX_CLOCK_DISAGREEMENT).toBe(12)
    expect(MAX_SIGNATURE_LEDGERS).toBe(120)
    expect(MAX_LEDGER_AGE_MS).toBe(30_000)
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    await signer(a).approve({
      ...request([{ b64 }]),
      clock: { sequence: SEQ + MAX_CLOCK_DISAGREEMENT, closedAt: 0 },
    })
    expect(a.get).toHaveBeenCalledTimes(1)
  })

  it('signs a request prepared minutes ago, bounded by its older clock', async () => {
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    // Prepared about five minutes before the tap: its clock never moves.
    const prepared = SEQ - 60
    await signer(a).approve({
      ...request([{ b64, expiration: prepared + MAX_SIGNATURE_LEDGERS }]),
      clock: { sequence: prepared, closedAt: 0 },
    })
    expect(a.get).toHaveBeenCalledTimes(1)
    const over = await signer(a)
      .approve({
        ...request([{ b64, expiration: prepared + MAX_SIGNATURE_LEDGERS + 1 }]),
        clock: { sequence: prepared, closedAt: 0 },
      })
      .catch((e) => e)
    expect((over as PasskeyApprovalRefused).code).toBe('ENTRY_EXPIRY')
    expect(a.get).toHaveBeenCalledTimes(1)
  })

  it('opens no prompt for a signature that would expire within a minute: prepare again', async () => {
    expect(MIN_SIGNATURE_LEDGERS).toBe(12)
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    // An honest request about seven minutes old: its clock and its expiry
    // are older than the page's reading.
    const prepared = SEQ - 84
    const r = await signer(a)
      .approve({
        ...request([{ b64, expiration: SEQ + MIN_SIGNATURE_LEDGERS - 1 }]),
        clock: { sequence: prepared, closedAt: 0 },
      })
      .catch((e) => e)
    expect((r as PasskeyApprovalRefused).code).toBe('REQUEST_STALE')
    expect(isStaleRequest(r)).toBe(true)
    expect(a.get).not.toHaveBeenCalled()
    await signer(a).approve(
      request([{ b64, expiration: SEQ + MIN_SIGNATURE_LEDGERS }])
    )
    expect(a.get).toHaveBeenCalledTimes(1)
  })

  it('opens no prompt for a request at or near the end of its time: prepare again', async () => {
    expect(MIN_REQUEST_TIME_MS).toBe(10_000)
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    const now = NOW
    const at = {
      now: () => now,
      ledger: () => ({ sequence: SEQ, readAt: now }),
    }
    const seconds = now / 1000
    for (const maxTime of [
      seconds + 10,
      seconds,
      seconds - 60,
      0,
      -1,
      seconds + 30.5,
    ]) {
      const r = await signer(a, at)
        .approve({ ...request([{ b64 }]), maxTime })
        .catch((e) => e)
      expect((r as PasskeyApprovalRefused).code).toBe('REQUEST_STALE')
    }
    expect(a.get).not.toHaveBeenCalled()
    await signer(a, at).approve({
      ...request([{ b64 }]),
      maxTime: seconds + 11,
    })
    expect(a.get).toHaveBeenCalledTimes(1)
  })

  it('names only a stale request as one to prepare again', async () => {
    const a = await authenticator()
    const more = preparedEntry(AMOUNT + BigInt(1))
    const r = await signer(a)
      .approve(request([{ b64: more.toXDR('base64') }]))
      .catch((e) => e)
    expect(isStaleRequest(r)).toBe(false)
    expect(isStaleRequest(new Error('x'))).toBe(false)
  })

  it('bounds the expiry by the lower of the two clocks', async () => {
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    const behind = SEQ - 10
    const over = await signer(a)
      .approve({
        ...request([{ b64, expiration: behind + MAX_SIGNATURE_LEDGERS + 1 }]),
        clock: { sequence: behind, closedAt: 0 },
      })
      .catch((e) => e)
    expect((over as PasskeyApprovalRefused).code).toBe('ENTRY_EXPIRY')
    expect(a.get).not.toHaveBeenCalled()
  })

  it('opens no prompt without a fresh ledger reading of its own', async () => {
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    for (const ledger of [
      () => null,
      // One ms past the limit.
      () => ({ sequence: SEQ, readAt: NOW - (MAX_LEDGER_AGE_MS + 1) }),
      () => ({ sequence: SEQ, readAt: NOW - 30_001 }),
      () => ({ sequence: 0, readAt: NOW }),
      () => ({ sequence: SEQ + 0.5, readAt: NOW }),
      () => ({ sequence: SEQ, readAt: NOW + 60_000 }),
    ]) {
      const r = await signer(a, { ledger })
        .approve(request([{ b64 }]))
        .catch((e) => e)
      expect((r as PasskeyApprovalRefused).code).toBe('LEDGER_UNKNOWN')
    }
    expect(a.get).not.toHaveBeenCalled()
    // Exactly at the limit, the reading is still fresh.
    await signer(a, {
      ledger: () => ({ sequence: SEQ, readAt: NOW - 30_000 }),
    }).approve(request([{ b64 }]))
    expect(a.get).toHaveBeenCalledTimes(1)
  })

  it('signs an address (V1) entry as public testnet issues it, with the V1 preimage', async () => {
    const a = await authenticator()
    const entry = preparedEntry(AMOUNT, true)
    const pending = signer(a).approve(request([{ b64: entry.toXDR('base64') }]))
    const options = a.calls[0]!.publicKey!
    expect(Buffer.from(options.challenge as Uint8Array).toString('hex')).toBe(
      kitDigest(entry, true).toString('hex')
    )
    const out = await pending
    if (out.kind !== 'auth') throw new Error('not auth')
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(
      out.signedEntries[0]!,
      'base64'
    )
    const creds = signed.credentials as unknown as {
      type: string
      value: xdr.SorobanAddressCredentials
    }
    expect(creds.type).toBe('sorobanCredentialsAddress')
    expect(Number(creds.value.signatureExpirationLedger)).toBe(EXPIRY)
  })

  it('refuses a malformed credential id as a shape refusal, with no prompt', async () => {
    const a = await authenticator()
    const b64 = preparedEntry().toXDR('base64')
    for (const credentialId of ['abcde', 'a', 'not base64url!']) {
      const r = await signer(a, { credentialId })
        .approve(request([{ b64 }]))
        .catch((e) => e)
      expect(r).toBeInstanceOf(PasskeyApprovalRefused)
      expect((r as PasskeyApprovalRefused).code).toBe('ENTRY_SHAPE')
    }
    expect(a.get).not.toHaveBeenCalled()
  })

  it('names a closed sheet as cancelled', async () => {
    const a = await authenticator()
    a.get.mockRejectedValueOnce(
      Object.assign(new Error('x'), { name: 'NotAllowedError' })
    )
    const r = await signer(a)
      .approve(request([{ b64: preparedEntry().toXDR('base64') }]))
      .catch((e) => e)
    expect((r as PasskeyApprovalRefused).code).toBe('PASSKEY_CANCELLED')
  })

  it('puts s in low-S form', () => {
    const n = BigInt(
      '0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'
    )
    const r = Buffer.alloc(32, 1)
    const high = n - BigInt(5)
    const s = Buffer.from(high.toString(16).padStart(64, '0'), 'hex')
    const out = compactLowS(der(new Uint8Array(Buffer.concat([r, s]))))
    expect(BigInt('0x' + Buffer.from(out.subarray(32)).toString('hex'))).toBe(
      BigInt(5)
    )
    expect(Buffer.from(out.subarray(0, 32)).equals(r)).toBe(true)
  })
})
