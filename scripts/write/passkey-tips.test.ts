/**
 * The tips block for a passkey writer, state by state: what it says and its
 * one action. Never a button that leads nowhere, never "On" before the
 * network confirms, and the article published throughout.
 */
import { describe, expect, it } from 'vitest'
import {
  PASSKEY_TIPS_WORDS as W,
  passkeyTipsView,
  slowWords,
  type TurnOnTipsState,
} from '@/lib/drafts/passkeyTips'
import { TIPS_NOT_HERE_STEP } from '@/lib/drafts/tipsRegistrar'

const on = { registration: true, turnOnTips: true }
const view = (input: Partial<Parameters<typeof passkeyTipsView>[0]> = {}) =>
  passkeyTipsView({
    stage: 'ready',
    availability: on,
    registration: { state: 'not_registered', published: true, next: 'turn_on' },
    tips: 'ready',
    title: 'The shelf',
    network: 'Stellar testnet',
    ...input,
  })

describe('whose block it is', () => {
  it('a writer with no passkey, or a sign-in passkey beside a wallet, keeps the wallet step', () => {
    expect(view({ stage: 'none' })).toBeNull()
    expect(view({ stage: 'wallet' })).toBeNull()
  })

  it('draws nothing while the account or the settings are loading', () => {
    expect(view({ stage: undefined })).toEqual({
      words: null,
      action: null,
      busy: false,
    })
    expect(view({ availability: undefined })).toEqual({
      words: null,
      action: null,
      busy: false,
    })
    expect(view({ registration: undefined })).toEqual({
      words: null,
      action: null,
      busy: false,
    })
  })

  it('where tips are not available at all: said first, with no share and no button', () => {
    for (const stage of ['setting-up', 'ready', 'failed'] as const)
      for (const turnOnTips of [true, false])
        expect(
          view({
            stage,
            availability: { registration: true, turnOnTips },
            registration: { state: 'unavailable', published: true },
          })
        ).toEqual({ words: TIPS_NOT_HERE_STEP, action: null, busy: false })
    expect(TIPS_NOT_HERE_STEP).not.toMatch(/%|you keep/i)
  })

  it('where passkey writers cannot turn tips on yet: one line, no button', () => {
    for (const stage of ['setting-up', 'ready', 'failed'] as const)
      expect(
        view({ stage, availability: { registration: true, turnOnTips: false } })
      ).toEqual({
        // No share: nothing here lets this writer have one yet.
        words: 'Tips are not on for passkey accounts yet.',
        action: null,
        busy: false,
      })
  })
})

describe('the account', () => {
  it('opening: the button waits, and past 10 s the line says testnet is slow', () => {
    expect(view({ stage: 'setting-up' })).toEqual({
      words: W.opening,
      action: { kind: 'turn-on', label: 'Turn on tips', waits: true },
      busy: false,
    })
    expect(view({ stage: 'setting-up', slow: true })!.words).toBe(
      slowWords('Stellar testnet')
    )
  })

  it('did not open: Try again, and once refused, no button', () => {
    expect(view({ stage: 'failed' })).toEqual({
      words: W.didNotOpen,
      action: { kind: 'retry-account', label: 'Try again' },
      busy: false,
    })
    expect(view({ stage: 'failed', retryRefused: true })).toEqual({
      words: W.later,
      action: null,
      busy: false,
    })
  })
})

describe('turning tips on', () => {
  const by = (tips: TurnOnTipsState) => view({ tips })

  it('checking: tips are off, and the button says it is checking (a tap opens nothing)', () => {
    for (const tips of ['idle', 'checking'] as const)
      expect(by(tips)).toEqual({
        words: W.off,
        action: { kind: 'turn-on', label: 'Checking…', waits: true },
        busy: false,
      })
  })

  it('ready: Turn on tips, usable', () => {
    expect(by('ready')).toEqual({
      words: W.off,
      action: { kind: 'turn-on', label: 'Turn on tips', waits: false },
      busy: false,
    })
  })

  it('approving names the one thing the passkey approves', () => {
    expect(by('approving')).toEqual({
      words:
        'Turning on tips. Your passkey approves one thing: register “The shelf” for tips. Stellar testnet. No money moves.',
      action: null,
      busy: true,
    })
  })

  it('names the configured network, never a fixed one', () => {
    const mainnet = { network: 'Stellar mainnet' }
    expect(view({ ...mainnet, tips: 'approving' })!.words).toContain(
      'for tips. Stellar mainnet. No money moves.'
    )
    expect(view({ ...mainnet, stage: 'setting-up', slow: true })!.words).toBe(
      'Stellar mainnet is slower than usual. Your article is live; tips can wait.'
    )
  })

  it('sent: checking until the network confirms; On only then', () => {
    expect(by('sending')!.words).toBe(W.checking)
    expect(by('confirming')!.words).toBe(W.checking)
    expect(by('on')).toEqual({
      words: 'Tips: On. You keep 97.5% of every tip.',
      action: null,
      busy: false,
    })
  })

  it('every stop keeps the article published and offers the next step', () => {
    expect(by('refused')).toEqual({
      words: W.refused,
      action: { kind: 'retry', label: 'Try again' },
      busy: false,
    })
    expect(by('failed')).toEqual({
      words: W.failed,
      action: { kind: 'retry', label: 'Try again' },
      busy: false,
    })
    expect(by('changed')).toEqual({
      words: W.changed,
      action: { kind: 'retry', label: 'Try again' },
      busy: false,
    })
    for (const words of [
      W.refused,
      W.failed,
      W.didNotOpen,
      slowWords('Stellar testnet'),
    ])
      expect(words).toMatch(/published|live/)
  })

  it('a request that ran out of time: nothing approved, and a press checks again', () => {
    expect(by('expired')).toEqual({
      words: W.expired,
      action: { kind: 'retry', label: 'Check again' },
      busy: false,
    })
  })

  it("Quilltip's limits: said in plain words, with no button that would ask again", () => {
    expect(by('budget')).toEqual({ words: W.budget, action: null, busy: false })
    expect(W.budget).toMatch(/today/)
    expect(W.budget).toMatch(/tomorrow/)
    expect(by('limited')).toEqual({
      words: W.limited,
      action: null,
      busy: false,
    })
    expect(by('waiting')).toEqual({
      words: W.waiting,
      action: null,
      busy: false,
    })
    for (const words of [W.budget, W.limited, W.waiting]) {
      expect(words).toMatch(/published/)
      expect(words).not.toMatch(/97\.5%|keep/)
    }
  })

  it('a page that cannot sign for the account: not available, no share, no button', () => {
    for (const tips of [
      'idle',
      'checking',
      'ready',
      'failed',
      'expired',
    ] as const)
      expect(view({ tips, closed: true })).toEqual({
        words: TIPS_NOT_HERE_STEP,
        action: null,
        busy: false,
      })
    for (const stage of ['setting-up', 'failed'] as const)
      expect(view({ stage, closed: true })?.action).toBeNull()
    expect(TIPS_NOT_HERE_STEP).not.toMatch(/97\.5%|of every tip/)
    // Tips already on say so whatever this page can sign.
    expect(
      view({
        closed: true,
        tips: 'idle',
        registration: {
          state: 'registered',
          published: true,
          payoutOutdated: false,
        },
      })?.words
    ).toBe(W.on)
  })

  it('no wallet word anywhere in the block', () => {
    for (const words of Object.values(W)) expect(words).not.toMatch(/wallet/i)
  })
})
