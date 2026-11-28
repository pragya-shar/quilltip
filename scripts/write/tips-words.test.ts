import { describe, expect, it } from 'vitest'
import {
  NO_WALLET,
  TIPS_NOT_HERE,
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
  it.each(pairs)('$name', (pair) => {
    const words = tipsBeforePublishing(pair.before, pair.address)!
    const step = after(pair)
    expect(words).toBeTruthy()
    // No wallet is named before publishing.
    expect(words).not.toMatch(/wallet/i)
    if (/turn them on/.test(words))
      expect(
        step.action ?? step.fix,
        `${pair.name}: ${step.words}`
      ).toBeTruthy()
    if (pair.before.state === 'unavailable') {
      expect(words).toBe(TIPS_NOT_HERE)
      expect(step.words).toBe(TIPS_NOT_HERE)
      expect(step.action).toBeNull()
      expect(step.fix).toBeNull()
    }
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
          "Tips are not available here yet. When they are, you keep 97.5% of every tip.",
          "Tips are not available here yet. When they are, you keep 97.5% of every tip.",
        ],
        [
          "tips not on this deployment, no address",
          "Tips are not available here yet. When they are, you keep 97.5% of every tip.",
          "Tips are not available here yet. When they are, you keep 97.5% of every tip.",
        ],
        [
          "a confirmed address",
          "Off until you turn them on, right after publishing. You keep 97.5% of every tip.",
          "Tips are off for this article until you turn them on.",
        ],
        [
          "no confirmed address",
          "Tips are off. You can turn them on after publishing.",
          "Tips are off. To turn them on, first confirm the address they are paid to.",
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
          "Paused: they go to an address that is no longer your confirmed one. You can confirm it again after publishing.",
          "Paused. Tips for this article go to GABC…WXYZ, which is no longer your confirmed receiving address. Confirm it again to resume them.",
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
