import { describe, expect, it } from 'vitest'
import {
  MAX_ACCEPTED_TOKENS,
  acceptedTokensOf,
  checkAcceptedTokens,
  chooseTipToken,
  isOwnToken,
} from '../../lib/tokens/accept'
import { activeTokens, tokenById } from '../../lib/tokens/registry'

const TAB_XLM = 'CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK'
const TAB_USDC = 'CAJS4RVGLFL2ANWW7W6Q4RGOZQXSVXW5BQKJ7A3ISE4EOUM5HHO77CQL'
const both = activeTokens({
  network: 'TESTNET',
  balanceContracts: `xlm:${TAB_XLM},usdc:${TAB_USDC}`,
})
const xlmOnly = activeTokens({ network: 'TESTNET', tabContractId: TAB_XLM })
const usdc = tokenById(both, 'usdc')!
const prices = { xlm: 0.125 }
const units = (n: number) => BigInt(Math.round(n * 10_000_000))

describe('what a writer accepts', () => {
  it('is every held token, dollar token first, until the writer chooses', () => {
    expect(acceptedTokensOf({}, both)).toEqual(['usdc', 'xlm'])
    expect(acceptedTokensOf({ acceptedTokens: null }, both)).toEqual([
      'usdc',
      'xlm',
    ])
    expect(acceptedTokensOf({}, xlmOnly)).toEqual(['xlm'])
  })

  it('keeps the writer order and drops a token no longer held', () => {
    expect(acceptedTokensOf({ acceptedTokens: ['xlm', 'usdc'] }, both)).toEqual(
      ['xlm', 'usdc']
    )
    expect(
      acceptedTokensOf({ acceptedTokens: ['usdc', 'xlm', 'usdc'] }, xlmOnly)
    ).toEqual(['xlm'])
    // A writer who accepts only one token is never paid in another.
    expect(acceptedTokensOf({ acceptedTokens: ['usdc'] }, xlmOnly)).toEqual([])
  })

  it('checks a choice: a list of held tokens, at least one', () => {
    expect(checkAcceptedTokens(['xlm', 'usdc', 'xlm'], both)).toEqual({
      ok: true,
      tokens: ['xlm', 'usdc'],
    })
    expect(checkAcceptedTokens(['usdc'], both)).toEqual({
      ok: true,
      tokens: ['usdc'],
    })
    expect(checkAcceptedTokens('usdc', both)).toMatchObject({
      ok: false,
      reason: 'not-a-list',
    })
    expect(checkAcceptedTokens([], both)).toMatchObject({
      ok: false,
      reason: 'empty',
    })
    expect(checkAcceptedTokens(['usdc'], xlmOnly)).toEqual({
      ok: false,
      reason: 'unknown-token',
      token: 'usdc',
    })
    expect(checkAcceptedTokens(['xlm', 7], both)).toMatchObject({
      ok: false,
      reason: 'unknown-token',
    })
    expect(MAX_ACCEPTED_TOKENS).toBe(8)
  })
})

describe('a project and its own token', () => {
  const toml = [
    {
      code: 'EURC',
      issuer: 'GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO',
    },
    { code: usdc.code, issuer: usdc.issuer! },
  ]

  it('holds when the verified domain is the token home and lists the asset', () => {
    expect(
      isOwnToken({
        token: usdc,
        verifiedDomain: 'Centre.io.',
        tomlCurrencies: toml,
      })
    ).toBe(true)
  })

  it('fails on another domain, an unverified profile, or a file without the asset', () => {
    expect(
      isOwnToken({
        token: usdc,
        verifiedDomain: 'example.com',
        tomlCurrencies: toml,
      })
    ).toBe(false)
    expect(
      isOwnToken({ token: usdc, verifiedDomain: null, tomlCurrencies: toml })
    ).toBe(false)
    expect(
      isOwnToken({
        token: usdc,
        verifiedDomain: 'centre.io',
        tomlCurrencies: [],
      })
    ).toBe(false)
    expect(
      isOwnToken({
        token: usdc,
        verifiedDomain: 'centre.io',
        tomlCurrencies: [{ code: 'USDC', issuer: toml[0]!.issuer }],
      })
    ).toBe(false)
    // The native asset belongs to no project.
    expect(
      isOwnToken({
        token: tokenById(both, 'xlm')!,
        verifiedDomain: 'stellar.org',
        tomlCurrencies: [{ code: 'XLM' }],
      })
    ).toBe(false)
  })
})

describe('the token a tip is drawn from', () => {
  const choose = (
    cents: number,
    accepted: string[],
    pots: Array<{ tokenId: string; spendable: bigint; key?: string }>,
    tokens = both
  ) => chooseTipToken<string>({ cents, accepted, pots, tokens, prices })

  it('takes the first accepted token whose pot covers the tip', () => {
    const pots = [
      { tokenId: 'xlm', spendable: units(100) },
      { tokenId: 'usdc', spendable: units(5) },
    ]
    const dollars = choose(100, ['usdc', 'xlm'], pots)
    expect(dollars).toMatchObject({ ok: true, baseUnits: units(1) })
    expect(dollars.ok && dollars.token.id).toBe('usdc')
    // The writer's order decides, not the reader's.
    const lumens = choose(100, ['xlm', 'usdc'], pots)
    expect(lumens.ok && lumens.token.id).toBe('xlm')
    expect(lumens.ok && lumens.baseUnits).toBe(units(8))
  })

  it('moves to the next accepted token when the first is short', () => {
    const r = choose(
      100,
      ['usdc', 'xlm'],
      [
        { tokenId: 'usdc', spendable: units(0.5) },
        { tokenId: 'xlm', spendable: units(100) },
      ]
    )
    expect(r.ok && r.token.id).toBe('xlm')
  })

  it('pays a writer who accepts one token only in that token', () => {
    const pots = [{ tokenId: 'xlm', spendable: units(1_000) }]
    expect(choose(100, ['usdc'], pots)).toMatchObject({
      ok: false,
      reason: 'add-token',
      token: { id: 'usdc' },
    })
    const held = choose(
      100,
      ['usdc'],
      [...pots, { tokenId: 'usdc', spendable: units(1) }]
    )
    expect(held.ok && held.token.id).toBe('usdc')
  })

  it('never combines pots or tokens to cover a tip', () => {
    // Two pots of 60 cents, and Lumens worth 60 cents: none alone covers $1.
    expect(
      choose(
        100,
        ['usdc', 'xlm'],
        [
          { tokenId: 'usdc', spendable: units(0.6), key: 'gift' },
          { tokenId: 'usdc', spendable: units(0.6), key: 'own' },
          { tokenId: 'xlm', spendable: units(4.8) },
        ]
      )
    ).toMatchObject({ ok: false, reason: 'short', token: { id: 'usdc' } })
  })

  it('returns the pot it chose, by the order the caller gave', () => {
    const r = choose(
      100,
      ['usdc'],
      [
        { tokenId: 'usdc', spendable: units(0.5), key: 'gift' },
        { tokenId: 'usdc', spendable: units(3), key: 'own' },
      ]
    )
    expect(r.ok && r.pot.key).toBe('own')
    const first = choose(
      100,
      ['usdc'],
      [
        { tokenId: 'usdc', spendable: units(5), key: 'gift' },
        { tokenId: 'usdc', spendable: units(3), key: 'own' },
      ]
    )
    expect(first.ok && first.pot.key).toBe('gift')
  })

  it('covers a tip exactly at the pot, and is short one base unit below', () => {
    expect(
      choose(100, ['usdc'], [{ tokenId: 'usdc', spendable: units(1) }]).ok
    ).toBe(true)
    expect(
      choose(
        100,
        ['usdc'],
        [{ tokenId: 'usdc', spendable: units(1) - BigInt(1) }]
      )
    ).toMatchObject({ ok: false, reason: 'short' })
  })

  it('says when the only money is in a token without a price', () => {
    expect(
      chooseTipToken({
        cents: 100,
        accepted: ['usdc', 'xlm'],
        pots: [{ tokenId: 'xlm', spendable: units(100) }],
        tokens: both,
        prices: {},
      })
    ).toMatchObject({
      ok: false,
      reason: 'price-unavailable',
      token: { id: 'xlm' },
    })
    // A dollar token needs no price.
    expect(
      chooseTipToken({
        cents: 100,
        accepted: ['usdc', 'xlm'],
        pots: [{ tokenId: 'usdc', spendable: units(2) }],
        tokens: both,
      }).ok
    ).toBe(true)
  })

  it('offers nothing when the writer accepts no held token', () => {
    expect(
      choose(
        100,
        ['usdc'],
        [{ tokenId: 'xlm', spendable: units(100) }],
        xlmOnly
      )
    ).toEqual({ ok: false, reason: 'writer-accepts-none' })
    expect(choose(100, [], [])).toEqual({
      ok: false,
      reason: 'writer-accepts-none',
    })
  })

  it('refuses an amount that is not a whole number of cents', () => {
    expect(() =>
      choose(0.5, ['usdc'], [{ tokenId: 'usdc', spendable: units(1) }])
    ).toThrow(/Invalid amount/)
  })
})
