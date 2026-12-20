import { describe, expect, it } from 'vitest'
import {
  CONFIRM_WALLET,
  EMAIL_NO_TIPS_STEP,
  NEEDS_ADDRESS,
  NO_WALLET,
  SIGNED_OUT_TIPS,
  TIPS_NOT_HERE,
  TIPS_NOT_HERE_STEP,
  tipsBeforePublishing,
  tipsState,
  tipsStepView,
  type Registration,
  type RegistrationState,
} from '../../lib/drafts/tipsRegistrar'

/**
 * The Tips words on both screens, for every state the account can give:
 * the Publish sheet before publishing, and the step after it. A sentence
 * before that promises turning tips on is always followed by a way to do
 * it; a deployment without tips never promises any.
 */
type Pair = {
  name: string
  before: RegistrationState
  after: RegistrationState
  address: boolean
  detail?: Registration
}

const pairs: Pair[] = [
  {
    name: 'tips not on this deployment',
    before: { state: 'unavailable', published: false },
    after: { state: 'unavailable', published: true },
    address: true,
  },
  {
    name: 'tips not on this deployment, no address',
    before: { state: 'unavailable', published: false },
    after: { state: 'unavailable', published: true },
    address: false,
  },
  {
    name: 'a confirmed address',
    before: { state: 'not_registered', published: false, next: 'publish' },
    after: { state: 'not_registered', published: true, next: 'turn_on' },
    address: true,
  },
  {
    name: 'no confirmed address',
    before: { state: 'not_registered', published: false, next: 'publish' },
    after: { state: 'not_registered', published: true, next: 'verify_wallet' },
    address: false,
  },
  {
    name: 'a request that failed before',
    before: { state: 'not_registered', published: false, next: 'publish' },
    after: { state: 'not_registered', published: true, next: 'retry' },
    address: true,
  },
  {
    name: 'a request on its way',
    before: { state: 'pending', published: false },
    after: { state: 'pending', published: true },
    address: true,
    detail: {
      v2Enabled: true,
      registration: null,
      submission: { status: 'SUBMITTED', needsReview: false },
    },
  },
  {
    name: 'held for a check',
    before: { state: 'held_for_review', published: false },
    after: { state: 'held_for_review', published: true },
    address: true,
  },
  {
    name: 'registered',
    before: { state: 'registered', published: false, payoutOutdated: false },
    after: { state: 'registered', published: true, payoutOutdated: false },
    address: true,
  },
  {
    name: 'registered to an address no longer confirmed',
    before: { state: 'registered', published: false, payoutOutdated: true },
    after: { state: 'registered', published: true, payoutOutdated: true },
    address: true,
    detail: {
      v2Enabled: true,
      registration: { status: 'REGISTERED', authorAddress: 'GABCDEFGHWXYZ' },
      submission: null,
    },
  },
]

const after = (pair: Pair) =>
  tipsStepView({
    recorded: tipsState(pair.after, pair.detail, 0),
    phase: null,
    result: null,
    feeStroops: null,
    title: 'The shelf',
    address: pair.address ? 'GDVE…ZA57' : null,
  })

describe('the Tips words before and after publishing', () => {
  it('an email writer with no wallet: plain words, the article published, and the way to confirm a wallet before Turn on tips', () => {
    const noAddress = pairs.find((p) => p.name === 'no confirmed address')!
    const step = tipsStepView({
      recorded: tipsState(noAddress.after, noAddress.detail, 0),
      phase: null,
      result: null,
      feeStroops: null,
      title: 'The shelf',
      address: null,
      noWallet: true,
    })
    expect(step.words).toBe(EMAIL_NO_TIPS_STEP)
    expect(step.words).toMatch(/published/)
    // Testnet is said wherever a wallet for money is asked for.
    expect(step.words).toMatch(/Stellar testnet wallet/)
    expect(step.words).not.toMatch(/address/i)
    expect(step.wallet).toBe(CONFIRM_WALLET)
    expect(step.action).toBeNull()
    expect(step.foot).toBeNull()
  })

  it.each(pairs)('$name', (pair) => {
    const words = tipsBeforePublishing(pair.before, pair.address)!
    const step = after(pair)
    expect(words).toBeTruthy()
    // No wallet is named before publishing, except where one is needed:
    // the row then uses the step's own word.
    if (words !== NEEDS_ADDRESS) expect(words).not.toMatch(/wallet/i)
    if (/turn them on/.test(words))
      expect(
        step.action ?? step.fix,
        `${pair.name}: ${step.words}`
      ).toBeTruthy()
    // No promise and no date, anywhere.
    expect(words).not.toMatch(/when they are|soon|yet\. When/i)
    expect(step.words).not.toMatch(/when they are|soon/i)
    // No link to the earlier pages for an address there is no step for.
    if (pair.after.state === 'not_registered' && !pair.address)
      expect(step.fix).toBeNull()
    if (pair.before.state === 'unavailable') {
      expect(words).toBe(TIPS_NOT_HERE)
      expect(step.words).toBe(TIPS_NOT_HERE_STEP)
      // No share promised for a tip that cannot happen.
      expect(step.words).not.toMatch(/97\.5%/)
      expect(step.action).toBeNull()
      expect(step.fix).toBeNull()
      expect(step.foot).toBeNull()
    }
    // The testnet line goes under the action, and only there.
    expect(step.foot).toBe(
      step.action ? 'Stellar testnet. No cash value.' : null
    )
  })

  it('signed out, promises no share by itself (lib/drafts/tipsRow.ts decides)', () => {
    expect(SIGNED_OUT_TIPS).not.toMatch(/%|keep|tip/i)
  })

  it('says nothing about tips until the account and the address are known', () => {
    expect(tipsBeforePublishing(undefined, true)).toBeNull()
    expect(
      tipsBeforePublishing(
        { state: 'unavailable', published: false },
        undefined
      )
    ).toBeNull()
  })

  it('the exact sentences', () => {
    expect(
      pairs.map((p) => [
        p.name,
        tipsBeforePublishing(p.before, p.address),
        after(p).words,
      ])
    ).toMatchInlineSnapshot(`
      [
        [
          "tips not on this deployment",
          "Not available right now",
          "Readers can read this article and keep its lines. Tips are not available on Quilltip right now.",
        ],
        [
          "tips not on this deployment, no address",
          "Not available right now",
          "Readers can read this article and keep its lines. Tips are not available on Quilltip right now.",
        ],
        [
          "a confirmed address",
          "Off until you turn them on, right after publishing. You keep 97.5% of every tip.",
          "Tips are off for this article until you turn them on. You keep 97.5% of every tip.",
        ],
        [
          "no confirmed address",
          "Need a wallet for your earnings",
          "Tips need a Stellar testnet wallet for your earnings. Confirm one, then turn tips on here. Your article is published and reads as usual.",
        ],
        [
          "a request that failed before",
          "Off until you turn them on, right after publishing. You keep 97.5% of every tip.",
          "Tips are off: the last request to turn them on was not confirmed.",
        ],
        [
          "a request on its way",
          "Checking that tips are on. This can take a minute.",
          "Checking that tips are on. This can take a minute.",
        ],
        [
          "held for a check",
          "Quilltip is checking this request. Tips stay off until it is done.",
          "Quilltip is checking this request. Tips stay off until it is done.",
        ],
        [
          "registered",
          "On. You keep 97.5% of every tip.",
          "On. You keep 97.5% of every tip.",
        ],
        [
          "registered to an address no longer confirmed",
          "Paused: they go to an address that is no longer your confirmed one.",
          "Tips for this article are paused. They go to GABC…WXYZ, which is no longer your confirmed wallet for earnings. Confirm GABC…WXYZ again to resume them.",
        ],
      ]
    `)
  })

  it('no wallet works in this browser: one sentence, and no action to try again', () => {
    const step = tipsStepView({
      recorded: { kind: 'off' },
      phase: null,
      result: {
        status: 'failed',
        code: NO_WALLET,
        title: 'No wallet works in this browser',
        detail: 'Nothing was signed.',
      },
      feeStroops: null,
      title: 'The shelf',
      address: 'GDVE…ZA57',
    })
    expect(step).toMatchObject({
      words:
        'Tips are off. No wallet that can turn them on works in this browser.',
      action: null,
      notice: null,
      fix: null,
    })
  })
})

describe('what a writer keeps', () => {
  it('is said from the fee the contracts take', async () => {
    const { WRITER_SHARE } = await import('../../lib/drafts/writerShare')
    const { FEE_BPS, BPS_DENOMINATOR } =
      await import('../../convex/lib/chain/fees')
    expect(WRITER_SHARE).toBe(`${100 - (FEE_BPS / BPS_DENOMINATOR) * 100}%`)
    expect(WRITER_SHARE).toBe('97.5%')
  })
})
