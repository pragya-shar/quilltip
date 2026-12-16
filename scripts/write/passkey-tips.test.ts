/**
 * The tips block for a passkey writer, state by state: what it says and its
 * one action. Never a button that leads nowhere, never "On" before the
 * network confirms, and the article published throughout.
 */
import { describe, expect, it } from 'vitest'
import {
  PASSKEY_TIPS_WORDS as W,
  passkeyTipsFoot,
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

  it('idle: tips are off, and Turn on tips asks for the request (nothing is asked before it)', () => {
    expect(by('idle')).toEqual({
      words: W.off,
      action: { kind: 'retry', label: 'Turn on tips' },
      busy: false,
    })
  })

  it('loading, reached without a press: tips are off, the button waits, and no request is spoken of', () => {
    expect(by('loading')).toEqual({
      words: W.off,
      action: { kind: 'turn-on', label: 'Turn on tips', waits: true },
      busy: false,
    })
  })

  it('checking, after a press: words while the request is prepared, and a tap opens nothing', () => {
    expect(by('checking')).toEqual({
      words: W.preparing,
      action: { kind: 'turn-on', label: 'Preparing…', waits: true },
      busy: false,
    })
  })

  it('no answer and no connection: said plainly, with no button; other states are unchanged', () => {
    for (const tips of ['loading', 'checking'] as const)
      expect(view({ tips, offline: true })).toEqual({
        words: W.offline,
        action: null,
        busy: false,
      })
    expect(W.offline).toMatch(/connection/)
    expect(W.offline).toMatch(/published/)
    for (const tips of ['idle', 'ready', 'on'] as const)
      expect(view({ tips, offline: true })).toEqual(view({ tips }))
  })

  it('no connection while the network confirms: said plainly, the request still sent, nothing to press', () => {
    expect(view({ tips: 'confirming', offline: true })).toEqual({
      words: W.confirmingOffline,
      action: null,
      busy: true,
    })
    // In the words the block uses for no connection.
    expect(W.confirmingOffline).toMatch(/^No connection right now\. /)
    expect(W.confirmingOffline).toMatch(/sent/)
    expect(W.confirmingOffline).toMatch(/published/)
    expect(passkeyTipsFoot(view({ tips: 'confirming', offline: true })!)).toBe(
      null
    )
  })

  it('no connection while the approval is still being sent: never said to be sent, nothing to press', () => {
    // The submit may wait for the connection: not known to be sent.
    expect(view({ tips: 'sending', offline: true })).toEqual({
      words: W.waitingOffline,
      action: null,
      busy: true,
    })
    expect(W.waitingOffline).toMatch(/^No connection right now\. /)
    expect(W.waitingOffline).not.toMatch(/sent/)
    expect(W.waitingOffline).toMatch(/published/)
    expect(passkeyTipsFoot(view({ tips: 'sending', offline: true })!)).toBe(
      null
    )
  })

  it('after a reload, a request already sent: checking at once, with nothing to press, until the network answers', () => {
    const checking = { words: W.checking, action: null, busy: true }
    // The account's record says sent, or has not said yet which.
    for (const recorded of ['confirming', 'loading'] as const)
      for (const tips of ['loading', 'idle'] as const)
        expect(view({ tips, recorded })).toEqual(checking)
    expect(
      view({ tips: 'idle', recorded: 'confirming', offline: true })
    ).toEqual({ words: W.confirmingOffline, action: null, busy: true })
    // A record not read yet may be one prepared and never sent.
    for (const tips of ['loading', 'idle'] as const)
      expect(view({ tips, recorded: 'loading', offline: true })).toEqual({
        words: W.waitingOffline,
        action: null,
        busy: true,
      })
    // Nothing sent: tips are off, as before.
    for (const recorded of ['off', 'unfinished', 'failed'] as const)
      expect(view({ tips: 'idle', recorded })).toEqual(view({ tips: 'idle' }))
    // The page's own request says where it stands.
    for (const tips of ['checking', 'ready', 'approving', 'refused'] as const)
      expect(view({ tips, recorded: 'confirming' })).toEqual(view({ tips }))
  })

  it('a passkey prompt that ended unused: one line says so, and one press opens it again', () => {
    // Closed, timed out, or refused by the browser: one error, one line
    // true for each.
    expect(view({ tips: 'ready', cancelled: true })).toEqual({
      words:
        'The passkey was not used, so nothing was sent. Your passkey approves one thing: register “The shelf” for tips. Stellar testnet. No money moves.',
      action: { kind: 'turn-on', label: 'Approve with passkey', waits: false },
      busy: false,
    })
    // Only the held request after a closed prompt says it.
    for (const tips of ['idle', 'checking', 'approving', 'refused'] as const)
      expect(view({ tips, cancelled: true })).toEqual(view({ tips }))
  })

  it('a passkey prompt nobody answers: says where to look, and Cancel', () => {
    const asked = view({ tips: 'approving' })!
    expect(asked).toMatchObject({ action: null, busy: true })
    expect(view({ tips: 'approving', unanswered: true })).toEqual({
      words: `${asked.words} Still waiting. Look for a passkey prompt from your device or browser.`,
      action: { kind: 'cancel', label: 'Cancel' },
      busy: false,
    })
    // Only while the prompt is open.
    for (const tips of ['ready', 'sending', 'confirming'] as const)
      expect(view({ tips, unanswered: true })).toEqual(view({ tips }))
  })

  it('the network beside the share and the offer, as the wallet step says it, once per screen', () => {
    const foot = 'Stellar testnet. No cash value.'
    for (const tips of ['idle', 'loading', 'checking', 'on'] as const)
      expect(passkeyTipsFoot(view({ tips })!)).toBe(foot)
    // Words that name the network already: no second line.
    for (const tips of ['ready', 'approving'] as const) {
      const shown = view({ tips })!
      expect(shown.words).toMatch(/Stellar testnet/)
      expect(passkeyTipsFoot(shown)).toBeNull()
    }
    expect(
      passkeyTipsFoot(
        view({
          registration: {
            state: 'registered',
            published: true,
            payoutOutdated: false,
          },
        })!
      )
    ).toBe(foot)
    // No offer and no share: no line.
    for (const input of [
      { tips: 'approving' as const },
      { tips: 'idle' as const, closed: true },
      { tips: 'idle' as const, offline: true, article: 'mismatch' as const },
      { tips: 'checking' as const, offline: true },
    ])
      expect(passkeyTipsFoot(view(input)!)).toBeNull()
    expect(passkeyTipsFoot({ words: null, action: null, busy: false })).toBe(
      null
    )
  })

  it('ready: names the one thing the passkey approves, and the press opens the passkey', () => {
    expect(by('ready')).toEqual({
      words:
        'Ready. Your passkey approves one thing: register “The shelf” for tips. Stellar testnet. No money moves.',
      action: { kind: 'turn-on', label: 'Approve with passkey', waits: false },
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

  it('a failure says what is known: not confirmed, never that nothing changed', () => {
    expect(W.failed).not.toMatch(/nothing changed|nothing was sent/i)
    expect(W.failed).toMatch(/not confirmed/)
    expect(W.failed).toMatch(/stays published/)
  })

  it('code that did not load: not available right now, and Try again', () => {
    expect(by('unavailable')).toEqual({
      words: W.unavailable,
      action: { kind: 'retry', label: 'Try again' },
      busy: false,
    })
    expect(W.unavailable).toMatch(/right now/)
    expect(W.unavailable).toMatch(/stays published/)
  })

  it('an answer for another article, author or title: nothing is asked, no button', () => {
    for (const tips of ['idle', 'ready', 'failed'] as const)
      expect(view({ tips, article: 'mismatch' })).toEqual({
        words: W.notChecked,
        action: null,
        busy: false,
      })
    expect(view({ tips: 'idle', article: 'unavailable' })).toEqual({
      words: W.unavailable,
      action: null,
      busy: false,
    })
    expect(view({ tips: 'idle', article: 'loading' })?.action).toEqual({
      kind: 'retry',
      label: 'Turn on tips',
    })
  })

  it('a refusal a press cannot change: plain words, no button', () => {
    expect(by('blocked')).toEqual({
      words: W.blocked,
      action: null,
      busy: false,
    })
    expect(W.blocked).toMatch(/published/)
  })

  it('a request that ran out of time: nothing approved, and a press checks again', () => {
    expect(by('expired')).toEqual({
      words: W.expired,
      action: { kind: 'retry', label: 'Try again' },
      busy: false,
    })
  })

  it("Quilltip's limits: said in plain words; Try again asks once, on the press", () => {
    const again = { kind: 'retry', label: 'Try again' }
    expect(by('budget')).toEqual({
      words: W.budget,
      action: again,
      busy: false,
    })
    expect(W.budget).toMatch(/today/)
    expect(W.budget).toMatch(/tomorrow/)
    expect(by('limited')).toEqual({
      words: W.limited,
      action: again,
      busy: false,
    })
    expect(by('waiting')).toEqual({
      words: W.waiting,
      action: again,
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
