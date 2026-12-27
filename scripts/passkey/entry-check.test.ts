/**
 * What a passkey may sign (lib/passkey/entryCheck.ts). The honest entry for
 * each call is built the way the sponsor prepares it (its policy's builder,
 * with address V2 credentials, as a node may return them; public testnet
 * returns address V1 today, and both are tested); it passes, and its digest
 * equals the SDK's. Each single changed field is refused.
 */
import { describe, expect, it } from 'vitest'
import {
  Address,
  Keypair,
  Networks,
  StrKey,
  hash,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  ENTRY_REFUSED_MESSAGE,
  checkEntryToSign,
  contractBytes,
  type BuildChain,
  type ExpectedCall,
} from '../../lib/passkey/entryCheck'
import {
  balanceCallArgs,
  contractFn,
  type BalanceCallSpec,
} from '../../convex/lib/sponsor/policy'

const c = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
const TAB = c(21)
const TOKEN = c(22)
const READER = c(7)
const OTHER = c(9)
const KEY = 'ab'.repeat(32)
const AMOUNT = BigInt(41_000_000)
const UNTIL = 6_100_000
const NONCE = BigInt('-6148914691236517206')
const EXPIRY = 5_000_120
const MAX_EXPIRY = 5_000_200

const chain: BuildChain = {
  networkPassphrase: Networks.TESTNET,
  tabContractId: TAB,
  tokenContractId: TOKEN,
}

type Over = {
  tab?: string
  token?: string
  credentialAddress?: string
  v1?: boolean
  signature?: xdr.ScVal
  extraSub?: boolean
  transferTo?: string
  transferAmount?: bigint
  noSub?: boolean
  fn?: string
  extraArg?: boolean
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

/** The entry the sponsor would return for a spec, with one field changed. */
function entryFor(
  spec: BalanceCallSpec,
  o: Over = {}
): xdr.SorobanAuthorizationEntry {
  const built = balanceCallArgs({ ...spec, tabContractId: o.tab ?? TAB })
  const subs: xdr.SorobanAuthorizedInvocation[] = []
  if (spec.amount > BigInt(0) && !o.noSub) {
    subs.push(
      inv(
        contractFn(o.token ?? TOKEN, 'transfer', [
          new Address(spec.reader).toScVal(),
          new Address(o.transferTo ?? o.tab ?? TAB).toScVal(),
          nativeToScVal(o.transferAmount ?? spec.amount, { type: 'i128' }),
        ])
      )
    )
  }
  if (o.extraSub) subs.push(inv(contractFn(OTHER, 'transfer', [])))
  const root = inv(
    contractFn(
      built.contract,
      o.fn ?? built.function,
      o.extraArg ? [...built.args, xdr.ScVal.scvU32(1)] : built.args
    ),
    subs
  )
  const creds = new xdr.SorobanAddressCredentials({
    address: new Address(o.credentialAddress ?? spec.reader).toScAddress(),
    nonce: NONCE,
    signatureExpirationLedger: 0,
    signature: o.signature ?? xdr.ScVal.scvVoid(),
  } as never)
  const C = xdr.SorobanCredentials as unknown as Record<
    string,
    (c: unknown) => xdr.SorobanCredentials
  >
  return new xdr.SorobanAuthorizationEntry({
    credentials: o.v1
      ? C.sorobanCredentialsAddress!(creds)
      : C.sorobanCredentialsAddressV2!(creds),
    rootInvocation: root,
  } as never)
}

/** The SDK's digest for an entry (what a correct signer signs). */
function sdkDigest(
  e: xdr.SorobanAuthorizationEntry,
  passphrase: string,
  v1 = false
): string {
  const P = xdr.HashIdPreimage as unknown as Record<
    string,
    (x: unknown) => xdr.HashIdPreimage
  >
  const X = xdr as unknown as Record<string, new (x: unknown) => unknown>
  const creds = (
    e.credentials as unknown as { value: xdr.SorobanAddressCredentials }
  ).value
  const fields = {
    networkId: hash(Buffer.from(passphrase)),
    nonce: NONCE,
    signatureExpirationLedger: EXPIRY,
    invocation: e.rootInvocation,
  }
  const pre = v1
    ? P.envelopeTypeSorobanAuthorization!(
        new X.HashIdPreimageSorobanAuthorization!(fields)
      )
    : P.envelopeTypeSorobanAuthorizationWithAddress!(
        new X.HashIdPreimageSorobanAuthorizationWithAddress!({
          ...fields,
          address: creds.address,
        })
      )
  return Buffer.from(hash(Buffer.from(pre.toXDR()))).toString('hex')
}

const key = { publicKey: KEY, validUntil: UNTIL, spendLimit: AMOUNT }
/** The balance calls; article registration and Design 1 rule calls have their own test files. */
type BalanceCall = 'open_session' | 'deposit' | 'register_key' | 'revoke_key'
const specs: Record<BalanceCall, BalanceCallSpec> = {
  open_session: {
    call: 'open_session',
    tabContractId: TAB,
    tokenContractId: TOKEN,
    reader: READER,
    amount: AMOUNT,
    key,
    keyId: null,
  },
  deposit: {
    call: 'deposit',
    tabContractId: TAB,
    tokenContractId: TOKEN,
    reader: READER,
    amount: AMOUNT,
    key: null,
    keyId: null,
  },
  register_key: {
    call: 'register_key',
    tabContractId: TAB,
    tokenContractId: TOKEN,
    reader: READER,
    amount: BigInt(0),
    key,
    keyId: null,
  },
  revoke_key: {
    call: 'revoke_key',
    tabContractId: TAB,
    tokenContractId: TOKEN,
    reader: READER,
    amount: BigInt(0),
    key: null,
    keyId: 3,
  },
}
const expectedKey = {
  publicKey: KEY,
  spendLimit: AMOUNT,
  maxValidUntil: UNTIL,
}
const expected: Record<BalanceCall, ExpectedCall> = {
  open_session: { call: 'open_session', amount: AMOUNT, key: expectedKey },
  deposit: { call: 'deposit', amount: AMOUNT },
  register_key: { call: 'register_key', key: expectedKey },
  revoke_key: { call: 'revoke_key', keyId: 3 },
}

function check(
  e: xdr.SorobanAuthorizationEntry | string,
  want: ExpectedCall,
  o: { account?: string; chain?: BuildChain; expiry?: number } = {}
) {
  return checkEntryToSign(
    typeof e === 'string' ? e : e.toXDR('base64'),
    want,
    o.account ?? READER,
    o.chain ?? chain,
    o.expiry ?? EXPIRY,
    MAX_EXPIRY
  )
}
const codeOf = (r: ReturnType<typeof check>) => (r.ok ? 'OK' : r.code)

describe('what a passkey may sign', () => {
  for (const call of Object.keys(specs) as BalanceCall[]) {
    describe(call, () => {
      const spec = specs[call]
      const want = expected[call]

      it('passes the honest entry and signs the digest the SDK computes', () => {
        const e = entryFor(spec)
        const r = check(e, want)
        expect(r.ok).toBe(true)
        if (!r.ok) return
        expect(Buffer.from(r.digest).toString('hex')).toBe(
          sdkDigest(e, Networks.TESTNET)
        )
        expect(r.credentials).toBe('addressV2')
        expect(r.signatureExpirationLedger).toBe(EXPIRY)
        // Legacy address credentials: the preimage without the address.
        const v1 = entryFor(spec, { v1: true })
        const r1 = check(v1, want)
        expect(r1.ok && Buffer.from(r1.digest).toString('hex')).toBe(
          sdkDigest(v1, Networks.TESTNET, true)
        )
      })

      it('binds the digest to the build network', () => {
        const r = check(entryFor(spec), want)
        expect(r.ok && Buffer.from(r.digest).toString('hex')).not.toBe(
          sdkDigest(entryFor(spec), Networks.PUBLIC)
        )
        const onPublic = check(entryFor(spec), want, {
          chain: { ...chain, networkPassphrase: Networks.PUBLIC },
        })
        expect(
          onPublic.ok && Buffer.from(onPublic.digest).toString('hex')
        ).toBe(sdkDigest(entryFor(spec), Networks.PUBLIC))
      })

      it('refuses another contract', () => {
        expect(codeOf(check(entryFor(spec, { tab: OTHER }), want))).toBe(
          'ENTRY_CONTRACT'
        )
      })

      it('refuses another function', () => {
        const other = call === 'revoke_key' ? 'withdraw' : 'revoke_key'
        expect(codeOf(check(entryFor(spec, { fn: other }), want))).toBe(
          'ENTRY_FUNCTION'
        )
      })

      it('refuses another account: in the credentials, or as the page knows it', () => {
        expect(
          codeOf(check(entryFor(spec, { credentialAddress: OTHER }), want))
        ).toBe('ENTRY_ACCOUNT')
        expect(codeOf(check(entryFor(spec), want, { account: OTHER }))).toBe(
          'ENTRY_ACCOUNT'
        )
        // The reader argument alone changed.
        expect(
          codeOf(
            check(
              entryFor(
                { ...spec, reader: OTHER },
                { credentialAddress: READER }
              ),
              want
            )
          )
        ).toMatch(/ENTRY_ARGUMENTS|ENTRY_SUBCALLS/)
      })

      it('refuses an extra sub-call', () => {
        expect(codeOf(check(entryFor(spec, { extraSub: true }), want))).toBe(
          'ENTRY_SUBCALLS'
        )
      })

      it('refuses an entry that is already signed, and an expiry past the page clock', () => {
        expect(
          codeOf(
            check(
              entryFor(spec, {
                signature: xdr.ScVal.scvBytes(Buffer.alloc(64)),
              }),
              want
            )
          )
        ).toBe('ENTRY_SIGNED')
        expect(
          codeOf(check(entryFor(spec), want, { expiry: MAX_EXPIRY + 1 }))
        ).toBe('ENTRY_EXPIRY')
      })
    })
  }

  it('refuses another amount, in the call or in its transfer', () => {
    for (const call of ['open_session', 'deposit'] as const) {
      const spec = specs[call]
      const more = { ...spec, amount: AMOUNT + BigInt(1) }
      expect(codeOf(check(entryFor(more), expected[call]))).toBe(
        'ENTRY_ARGUMENTS'
      )
      expect(
        codeOf(
          check(
            entryFor(spec, { transferAmount: AMOUNT * BigInt(2) }),
            expected[call]
          )
        )
      ).toBe('ENTRY_SUBCALLS')
      expect(
        codeOf(check(entryFor(spec, { transferTo: OTHER }), expected[call]))
      ).toBe('ENTRY_SUBCALLS')
      expect(
        codeOf(check(entryFor(spec, { token: OTHER }), expected[call]))
      ).toBe('ENTRY_SUBCALLS')
      expect(
        codeOf(check(entryFor(spec, { noSub: true }), expected[call]))
      ).toBe('ENTRY_SUBCALLS')
    }
  })

  it('refuses another device key, a higher cap or a later expiry', () => {
    for (const call of ['open_session', 'register_key'] as const) {
      const spec = specs[call]
      const k = spec.key!
      for (const changed of [
        { ...k, publicKey: 'cd'.repeat(32) },
        { ...k, spendLimit: k.spendLimit + BigInt(1) },
        { ...k, validUntil: UNTIL + 1 },
      ]) {
        expect(
          codeOf(check(entryFor({ ...spec, key: changed }), expected[call]))
        ).toBe('ENTRY_ARGUMENTS')
      }
    }
    expect(
      codeOf(
        check(entryFor({ ...specs.revoke_key, keyId: 4 }), expected.revoke_key)
      )
    ).toBe('ENTRY_ARGUMENTS')
  })

  it('refuses what it cannot read: garbage, trailing bytes, source-account credentials, a creation', () => {
    expect(codeOf(check('not base64!', expected.deposit))).toBe(
      'ENTRY_UNREADABLE'
    )
    expect(codeOf(check('', expected.deposit))).toBe('ENTRY_UNREADABLE')
    const honest = Buffer.from(entryFor(specs.deposit).toXDR())
    expect(
      codeOf(
        check(
          Buffer.concat([honest, Buffer.alloc(4)]).toString('base64'),
          expected.deposit
        )
      )
    ).toBe('ENTRY_UNREADABLE')
    expect(
      codeOf(
        check(
          honest.subarray(0, honest.length - 3).toString('base64'),
          expected.deposit
        )
      )
    ).toBe('ENTRY_UNREADABLE')
    const source = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: entryFor(specs.deposit).rootInvocation,
    } as never)
    expect(codeOf(check(source, expected.deposit))).toBe('ENTRY_CREDENTIALS')
    const creation = new xdr.SorobanAuthorizationEntry({
      credentials: entryFor(specs.deposit).credentials,
      rootInvocation: inv(
        xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(
          new xdr.CreateContractArgsV2({
            contractIdPreimage:
              xdr.ContractIdPreimage.contractIdPreimageFromAddress(
                new xdr.ContractIdPreimageFromAddress({
                  address: new Address(READER).toScAddress(),
                  salt: Buffer.alloc(32, 1),
                } as never)
              ),
            executable: xdr.ContractExecutable.contractExecutableWasm(
              Buffer.alloc(32, 2)
            ),
            constructorArgs: [],
          } as never)
        )
      ),
    } as never)
    expect(codeOf(check(creation, expected.deposit))).toBe('ENTRY_FUNCTION')
    // A wallet (G) address where a contract is expected.
    expect(
      codeOf(
        check(
          entryFor(specs.deposit, {
            credentialAddress: Keypair.random().publicKey(),
          }),
          expected.deposit
        )
      )
    ).toBe('ENTRY_ACCOUNT')
  })

  it('never takes a call shape it was not asked for', () => {
    // The honest deposit, checked against an open_session the page showed.
    expect(codeOf(check(entryFor(specs.deposit), expected.open_session))).toBe(
      'ENTRY_FUNCTION'
    )
    // A deposit of zero is not a deposit.
    expect(
      codeOf(
        check(entryFor(specs.deposit), { call: 'deposit', amount: BigInt(0) })
      )
    ).toBe('ENTRY_ARGUMENTS')
  })

  it('reads contract addresses with their checksum', () => {
    expect(Buffer.from(contractBytes(TAB)).toString('hex')).toBe(
      Buffer.alloc(32, 21).toString('hex')
    )
    const bad = TAB.slice(0, -1) + (TAB.endsWith('A') ? 'B' : 'A')
    expect(() => contractBytes(bad)).toThrow()
    expect(() => contractBytes(Keypair.random().publicKey())).toThrow()
  })

  it('tells the person one sentence', () => {
    expect(ENTRY_REFUSED_MESSAGE).toBe('Nothing was approved.')
  })

  it('refuses a call kind it has no rule for, whatever its arguments', () => {
    for (const fn of ['withdraw_start', 'settle_own', 'claim']) {
      const unknown = { call: fn } as unknown as ExpectedCall
      expect(codeOf(check(entryFor(specs.revoke_key, { fn }), unknown))).toBe(
        'ENTRY_FUNCTION'
      )
    }
  })

  it('refuses a bound that is not a positive integer (a missing clock gives NaN)', () => {
    for (const bound of [Number.NaN, 0, -1, MAX_EXPIRY + 0.5, Infinity]) {
      const r = checkEntryToSign(
        entryFor(specs.deposit).toXDR('base64'),
        expected.deposit,
        READER,
        chain,
        4_294_967_295,
        bound
      )
      expect(r.ok ? 'OK' : r.code).toBe('ENTRY_EXPIRY')
    }
  })

  it('refuses an expiry of zero or below (never a wrapped ledger)', () => {
    for (const expiration of [0, -1]) {
      const r = checkEntryToSign(
        entryFor(specs.deposit).toXDR('base64'),
        expected.deposit,
        READER,
        chain,
        expiration,
        MAX_EXPIRY
      )
      expect(r.ok ? 'OK' : r.code).toBe('ENTRY_EXPIRY')
    }
  })

  for (const call of [
    'open_session',
    'deposit',
    'register_key',
    'revoke_key',
  ] as const) {
    it(`refuses an extra argument on ${call}`, () => {
      expect(
        codeOf(check(entryFor(specs[call], { extraArg: true }), expected[call]))
      ).toBe('ENTRY_ARGUMENTS')
    })
  }

  for (const call of ['open_session', 'deposit'] as const) {
    it(`refuses another reader argument on ${call}, even with a matching transfer`, () => {
      const e = entryFor(
        { ...specs[call], reader: OTHER },
        { credentialAddress: READER }
      )
      expect(codeOf(check(e, expected[call]))).toBe('ENTRY_ARGUMENTS')
    })
  }
})
