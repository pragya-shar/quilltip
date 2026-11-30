/**
 * An article's registration for tips, as a passkey may sign it
 * (lib/passkey/entryCheck.ts, `register_article`): the honest entry passes
 * and its digest equals the SDK's; each changed field is refused, including a
 * content hash that is not the one the page computed from the text it shows.
 */
import { describe, expect, it } from 'vitest'
import { Address, Networks, StrKey, hash, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  checkEntryToSign,
  type BuildChain,
  type ExpectedCall,
} from '../../lib/passkey/entryCheck'
import { contractFn } from '../../convex/lib/sponsor/policy'
import {
  articleContentHashHex,
  articleRefHex,
} from '../../convex/lib/chain/ids'

const c = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
const CORE = c(31)
const TAB = c(21)
const TOKEN = c(22)
const WRITER = c(7)
const OTHER = c(9)
const NONCE = BigInt('-6148914691236517206')
const EXPIRY = 5_000_120
const MAX_EXPIRY = 5_000_200

const chain: BuildChain = {
  networkPassphrase: Networks.TESTNET,
  tabContractId: TAB,
  tokenContractId: TOKEN,
  coreContractId: CORE,
}

const article = {
  articleId: 'k57article000000000000000000000',
  authorId: 'k57writer0000000000000000000000',
  title: 'On small tips',
  content: {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'One line.' }] },
    ],
  },
  contentVersion: 1,
}

const bytes = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'))

type Over = {
  core?: string
  fn?: string
  author?: string
  credentialAddress?: string
  articleRef?: string
  contentHash?: string
  arweave?: xdr.ScVal
  splits?: xdr.ScVal
  extraArg?: boolean
  sub?: boolean
  signature?: xdr.ScVal
}

function entryFor(
  e: { articleRef: string; contentHash: string },
  o: Over = {}
): xdr.SorobanAuthorizationEntry {
  const args = [
    new Address(o.author ?? WRITER).toScVal(),
    bytes(o.articleRef ?? e.articleRef),
    bytes(o.contentHash ?? e.contentHash),
    o.arweave ?? xdr.ScVal.scvVoid(),
    o.splits ?? xdr.ScVal.scvVec([]),
  ]
  if (o.extraArg) args.push(xdr.ScVal.scvU32(1))
  const subs = o.sub
    ? [
        new xdr.SorobanAuthorizedInvocation({
          function: contractFn(OTHER, 'transfer', []),
          subInvocations: [],
        } as never),
      ]
    : []
  const root = new xdr.SorobanAuthorizedInvocation({
    function: contractFn(o.core ?? CORE, o.fn ?? 'register_article', args),
    subInvocations: subs,
  } as never)
  const creds = new xdr.SorobanAddressCredentials({
    address: new Address(o.credentialAddress ?? WRITER).toScAddress(),
    nonce: NONCE,
    signatureExpirationLedger: 0,
    signature: o.signature ?? xdr.ScVal.scvVoid(),
  } as never)
  const C = xdr.SorobanCredentials as unknown as Record<
    string,
    (c: unknown) => xdr.SorobanCredentials
  >
  return new xdr.SorobanAuthorizationEntry({
    credentials: C.sorobanCredentialsAddressV2!(creds),
    rootInvocation: root,
  } as never)
}

function sdkDigest(e: xdr.SorobanAuthorizationEntry): string {
  const P = xdr.HashIdPreimage as unknown as Record<
    string,
    (x: unknown) => xdr.HashIdPreimage
  >
  const X = xdr as unknown as Record<string, new (x: unknown) => unknown>
  const creds = (
    e.credentials as unknown as { value: xdr.SorobanAddressCredentials }
  ).value
  const pre = P.envelopeTypeSorobanAuthorizationWithAddress!(
    new X.HashIdPreimageSorobanAuthorizationWithAddress!({
      networkId: hash(Buffer.from(Networks.TESTNET)),
      nonce: NONCE,
      signatureExpirationLedger: EXPIRY,
      address: creds.address,
      invocation: e.rootInvocation,
    })
  )
  return Buffer.from(hash(pre.toXDR())).toString('hex')
}

async function honest() {
  const articleRef = await articleRefHex(article.articleId)
  const contentHash = await articleContentHashHex(article)
  const expected: ExpectedCall = {
    call: 'register_article',
    articleRef,
    contentHash,
    arweaveId: null,
  }
  return { articleRef, contentHash, expected }
}

const run = (
  e: xdr.SorobanAuthorizationEntry,
  expected: ExpectedCall,
  ch: BuildChain = chain
) =>
  checkEntryToSign(e.toXDR('base64'), expected, WRITER, ch, EXPIRY, MAX_EXPIRY)

const codeOf = (r: ReturnType<typeof run>) => (r.ok ? 'OK' : r.code)

describe('register_article', () => {
  it('passes the honest entry, and its digest is the SDK one', async () => {
    const h = await honest()
    const e = entryFor(h)
    const r = run(e, h.expected)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(Buffer.from(r.digest).toString('hex')).toBe(sdkDigest(e))
    expect(r.contexts).toBe(1)
  })

  it('passes an anchored Arweave id that is the one the page expects', async () => {
    const h = await honest()
    const arweave = 'cd'.repeat(32)
    const e = entryFor(h, { arweave: bytes(arweave) })
    expect(codeOf(run(e, { ...h.expected, arweaveId: arweave }))).toBe('OK')
    expect(codeOf(run(e, h.expected))).toBe('ENTRY_ARGUMENTS')
    expect(
      codeOf(run(entryFor(h), { ...h.expected, arweaveId: arweave }))
    ).toBe('ENTRY_ARGUMENTS')
  })

  it('refuses a content hash the page did not compute from the text it shows', async () => {
    const h = await honest()
    // The server registers other text under the writer's name.
    const other = await articleContentHashHex({
      ...article,
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Not what I wrote.' }],
          },
        ],
      },
    })
    expect(codeOf(run(entryFor(h, { contentHash: other }), h.expected))).toBe(
      'ENTRY_ARGUMENTS'
    )
    // A new version of the same text is another hash too.
    const v2 = await articleContentHashHex({ ...article, contentVersion: 2 })
    expect(codeOf(run(entryFor(h, { contentHash: v2 }), h.expected))).toBe(
      'ENTRY_ARGUMENTS'
    )
  })

  const refused: [string, Over, string][] = [
    ['another contract', { core: OTHER }, 'ENTRY_CONTRACT'],
    ['another function', { fn: 'update_content' }, 'ENTRY_FUNCTION'],
    ['another author', { author: OTHER }, 'ENTRY_ARGUMENTS'],
    ['another signer', { credentialAddress: OTHER }, 'ENTRY_ACCOUNT'],
    ['another article', { articleRef: 'ef'.repeat(32) }, 'ENTRY_ARGUMENTS'],
    ['an extra argument', { extraArg: true }, 'ENTRY_ARGUMENTS'],
    ['a nested call', { sub: true }, 'ENTRY_SUBCALLS'],
    [
      'an entry already signed',
      { signature: xdr.ScVal.scvU32(1) },
      'ENTRY_SIGNED',
    ],
    [
      'shares to anyone',
      {
        splits: xdr.ScVal.scvVec([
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
        ]),
      },
      'ENTRY_ARGUMENTS',
    ],
    [
      'splits that are not a vector',
      { splits: xdr.ScVal.scvVoid() },
      'ENTRY_ARGUMENTS',
    ],
  ]
  for (const [name, o, code] of refused) {
    it(`refuses ${name}`, async () => {
      const h = await honest()
      expect(codeOf(run(entryFor(h, o), h.expected))).toBe(code)
    })
  }

  it('refuses a registration when the build names no article registry', async () => {
    const h = await honest()
    const { coreContractId: _, ...noCore } = chain
    expect(codeOf(run(entryFor(h), h.expected, noCore))).toBe('ENTRY_CONTRACT')
  })

  it('never passes a registration entry checked as a balance call, or the reverse', async () => {
    const h = await honest()
    expect(codeOf(run(entryFor(h), { call: 'revoke_key', keyId: 1 }))).toBe(
      'ENTRY_CONTRACT'
    )
  })
})
