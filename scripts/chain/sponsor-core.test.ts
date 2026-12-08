/**
 * The sponsor's article registration (convex/lib/sponsor/policy.ts,
 * `register_article`): the call is built only from server values with no
 * shares, and the auth a simulation asks for must be exactly that call, for
 * the author, with nothing nested.
 */
import { describe, expect, it } from 'vitest'
import {
  Address,
  BASE_FEE,
  StrKey,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  OPEN_REGISTRATIONS_PER_USER,
  REGISTER_ARTICLE_FEE_CAP,
  REPREPARES_PER_DAY,
  REPREPARES_PER_HOUR,
  SponsorRefusal,
  checkCoreSpec,
  checkRecordedAuthFor,
  checkRecordedCoreAuth,
  commitStroops,
  contractFn,
  coreCallArgs,
  sponsoredCallArgs,
  type CoreCallSpec,
} from '../../convex/lib/sponsor/policy'

const c = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
const CORE = c(31)
const WRITER = c(7)
const OTHER = c(9)

const spec = (over: Partial<CoreCallSpec> = {}): CoreCallSpec => ({
  call: 'register_article',
  coreContractId: CORE,
  reader: WRITER,
  articleRef: 'aa'.repeat(32),
  contentHash: 'bb'.repeat(32),
  arweaveId: null,
  ...over,
})

function code(f: () => unknown): string {
  try {
    f()
    return 'ALLOWED'
  } catch (e) {
    return e instanceof SponsorRefusal ? e.code : `UNEXPECTED ${String(e)}`
  }
}

function entry(o: {
  address?: string
  args?: xdr.ScVal[]
  contract?: string
  fn?: string
  subs?: xdr.SorobanAuthorizedInvocation[]
  source?: boolean
}): xdr.SorobanAuthorizationEntry {
  const built = coreCallArgs(spec())
  const root = new xdr.SorobanAuthorizedInvocation({
    function: contractFn(
      o.contract ?? built.contract,
      o.fn ?? built.function,
      o.args ?? built.args
    ),
    subInvocations: o.subs ?? [],
  } as never)
  const C = xdr.SorobanCredentials as unknown as Record<
    string,
    (c?: unknown) => xdr.SorobanCredentials
  >
  const credentials = o.source
    ? C.sorobanCredentialsSourceAccount!()
    : C.sorobanCredentialsAddressV2!(
        new xdr.SorobanAddressCredentials({
          address: new Address(o.address ?? WRITER).toScAddress(),
          nonce: BigInt(5),
          signatureExpirationLedger: 0,
          signature: xdr.ScVal.scvVoid(),
        } as never)
      )
  return new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: root,
  } as never)
}

describe('the registration call', () => {
  it('is register_article with the author, the anchor and no shares', () => {
    const b = coreCallArgs(spec())
    expect(b.contract).toBe(CORE)
    expect(b.function).toBe('register_article')
    expect(b.args).toHaveLength(5)
    expect(Address.fromScVal(b.args[0]!).toString()).toBe(WRITER)
    expect(Buffer.from(scValToNative(b.args[1]!)).toString('hex')).toBe(
      'aa'.repeat(32)
    )
    expect(Buffer.from(scValToNative(b.args[2]!)).toString('hex')).toBe(
      'bb'.repeat(32)
    )
    expect(scValToNative(b.args[3]!)).toBeNull()
    expect(scValToNative(b.args[4]!)).toEqual([])
    const withArweave = coreCallArgs(spec({ arweaveId: 'cc'.repeat(32) }))
    expect(
      Buffer.from(scValToNative(withArweave.args[3]!)).toString('hex')
    ).toBe('cc'.repeat(32))
    expect(sponsoredCallArgs(spec())).toEqual(b)
  })

  it('refuses a spec that is not exactly the allowed shape', () => {
    for (const bad of [
      spec({
        reader: 'GAAH4OT36RRCCAGKARGPN2HLHT2NOBVFHO4GUHA6CF7UKQ4MMV24WQ4N',
      }),
      spec({ coreContractId: 'not a contract' }),
      spec({ articleRef: 'AA'.repeat(32) }),
      spec({ contentHash: 'bb'.repeat(31) }),
      spec({ arweaveId: 'zz'.repeat(32) }),
      { ...spec(), call: 'update_content' } as unknown as CoreCallSpec,
    ]) {
      expect(code(() => checkCoreSpec(bad))).toBe('SPONSOR_INVALID')
    }
  })

  it('commits the registration cap plus the inclusion fee', () => {
    expect(commitStroops('register_article')).toBe(
      REGISTER_ARTICLE_FEE_CAP + BigInt(BASE_FEE)
    )
  })

  it('caps a registration at 3,000,000 stroops of resource fee, 3,000,100 committed', () => {
    // Set from the testnet measurement (policy.ts): the signed registration
    // charged 2,074,327 to 2,225,996. A change of the value is a decision,
    // so it fails here first.
    expect(REGISTER_ARTICLE_FEE_CAP).toBe(BigInt(3_000_000))
    expect(commitStroops('register_article')).toBe(BigInt(3_000_100))
  })

  it('holds a writer to 2 open registrations and 40 re-prepares a day', () => {
    // The bounds the policy comment states rest on these values: a change
    // of one is a decision, so it fails here first.
    expect(OPEN_REGISTRATIONS_PER_USER).toBe(2)
    expect(REPREPARES_PER_DAY).toBe(40)
    expect(REPREPARES_PER_HOUR).toBe(30)
  })
})

describe('the auth a registration may ask for', () => {
  it('accepts exactly the built call for the author', () => {
    expect(code(() => checkRecordedCoreAuth([entry({})], spec()))).toBe(
      'ALLOWED'
    )
    expect(code(() => checkRecordedAuthFor([entry({})], spec()))).toBe(
      'ALLOWED'
    )
  })

  const share = xdr.ScVal.scvVec([
    xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('bps'),
        val: xdr.ScVal.scvU32(500),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('recipient'),
        val: new Address(OTHER).toScVal(),
      }),
    ]),
  ])
  const built = coreCallArgs(spec())
  const refused: [string, Parameters<typeof entry>[0]][] = [
    ['another signer', { address: OTHER }],
    ['another contract', { contract: OTHER }],
    ['another function', { fn: 'update_content' }],
    ['shares to someone else', { args: [...built.args.slice(0, 4), share] }],
    [
      'another content hash',
      {
        args: [
          built.args[0]!,
          built.args[1]!,
          xdr.ScVal.scvBytes(Buffer.alloc(32, 1)),
          ...built.args.slice(3),
        ],
      },
    ],
    [
      'a nested call',
      {
        subs: [
          new xdr.SorobanAuthorizedInvocation({
            function: contractFn(OTHER, 'transfer', []),
            subInvocations: [],
          } as never),
        ],
      },
    ],
    ['source-account credentials', { source: true }],
  ]
  for (const [name, o] of refused) {
    it(`refuses ${name}`, () => {
      expect(code(() => checkRecordedCoreAuth([entry(o)], spec()))).toBe(
        'SPONSOR_AUTH_REFUSED'
      )
    })
  }

  it('refuses no entry or two entries', () => {
    expect(code(() => checkRecordedCoreAuth([], spec()))).toBe(
      'SPONSOR_AUTH_REFUSED'
    )
    expect(
      code(() => checkRecordedCoreAuth([entry({}), entry({})], spec()))
    ).toBe('SPONSOR_AUTH_REFUSED')
  })
})
