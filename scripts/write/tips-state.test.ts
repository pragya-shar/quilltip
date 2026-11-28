import { describe, expect, it } from 'vitest'
import {
  FEE_CEILING_STROOPS,
  feeRefusal,
  formatXlm,
  stellarNetworkName,
  tipsState,
  tipsStepView,
  type Registration,
  type RegistrarResult,
  type TipsState,
} from '../../lib/drafts/tipsRegistrar'

const NOW = Date.UTC(2026, 10, 28, 9, 0, 0)
const reg = (
  submission: {
    status: string
    maxTime?: number
    needsReview?: boolean
  } | null,
  registration: { status: string; authorAddress?: string } | null = null,
  extra: Partial<NonNullable<Registration>> = {}
): Registration => ({
  v2Enabled: true,
  registration,
  submission: submission ? { needsReview: false, ...submission } : null,
  ...extra,
})
const view = (
  recorded: TipsState,
  result: RegistrarResult | null = null,
  over: Partial<Parameters<typeof tipsStepView>[0]> = {}
) =>
  tipsStepView({
    recorded,
    phase: null,
    result,
    feeStroops: null,
    title: 'The shelf',
    address: 'GABC…WXYZ',
    ...over,
  })

describe('the tips state, from the account’s record', () => {
  it('reads every state', () => {
    expect(tipsState(undefined, NOW)).toEqual({ kind: 'loading' })
    expect(tipsState(null, NOW)).toEqual({ kind: 'off' })
    expect(tipsState(reg(null), NOW)).toEqual({ kind: 'off' })
    expect(tipsState({ ...reg(null)!, v2Enabled: false }, NOW)).toEqual({
      kind: 'not-here',
    })
    expect(
      tipsState(reg({ status: 'CONFIRMED' }, { status: 'REGISTERED' }), NOW)
    ).toEqual({ kind: 'on' })
    expect(tipsState(reg({ status: 'SUBMITTED' }), NOW)).toEqual({
      kind: 'confirming',
    })
    expect(
      tipsState(reg({ status: 'SUBMITTED', needsReview: true }), NOW)
    ).toEqual({ kind: 'review' })
    expect(tipsState(reg({ status: 'FAILED' }), NOW)).toEqual({
      kind: 'failed',
    })
    expect(tipsState(reg({ status: 'EXPIRED' }), NOW)).toEqual({
      kind: 'failed',
    })
  })

  it('a request prepared and not sent is not a submission: unfinished until its time bound, then off', () => {
    const maxTime = Math.floor(NOW / 1000) + 240
    expect(tipsState(reg({ status: 'PREPARED', maxTime }), NOW)).toEqual({
      kind: 'unfinished',
      until: maxTime * 1000,
    })
    expect(
      tipsState(reg({ status: 'PREPARED', maxTime }), maxTime * 1000 + 1)
    ).toEqual({ kind: 'off' })
  })

  it('registered but paying an address no longer confirmed is paused, not on', () => {
    const address = `G${'A'.repeat(51)}WXYZ`
    expect(
      tipsState(
        reg(
          { status: 'CONFIRMED' },
          { status: 'REGISTERED', authorAddress: address },
          { payoutOutdated: true }
        ),
        NOW
      )
    ).toEqual({ kind: 'paused', address })
  })
})

describe('what the step says and offers', () => {
  it('sent from here and then failed or expired: says tips are off and offers the action again', () => {
    const submitted: RegistrarResult = { status: 'submitted' }
    for (const status of ['FAILED', 'EXPIRED']) {
      const shown = view(tipsState(reg({ status }), NOW), submitted)
      expect(shown.words, status).toBe(
        'Tips are off: the request was sent but not confirmed.'
      )
      expect(shown.action, status).toBe('try-again')
      expect(shown.notice?.text, status).toMatch(/did not confirm the request/)
    }
  })

  it('sent from here: checking while the account has not recorded how it ended', () => {
    const submitted: RegistrarResult = { status: 'submitted' }
    for (const recorded of [
      tipsState(reg(null), NOW),
      tipsState(
        reg({ status: 'PREPARED', maxTime: Math.floor(NOW / 1000) + 60 }),
        NOW
      ),
      tipsState(reg({ status: 'SUBMITTED' }), NOW),
    ]) {
      const shown = view(recorded, submitted)
      expect(shown.words).toBe(
        'Checking that tips are on. This can take a minute.'
      )
      expect(shown.action).toBeNull()
    }
  })

  it('cancelled here, then another tab sent a request: checking, never "off"', () => {
    const shown = view(tipsState(reg({ status: 'SUBMITTED' }), NOW), {
      status: 'cancelled',
    })
    expect(shown.words).toBe(
      'Checking that tips are on. This can take a minute.'
    )
    expect(shown.action).toBeNull()
    expect(shown.notice).toBeNull()
  })

  it('after a reload before signing: says the wallet step was not finished and offers the action', () => {
    const maxTime = Math.floor(NOW / 1000) + 240
    const shown = view(tipsState(reg({ status: 'PREPARED', maxTime }), NOW))
    expect(shown.words).toMatch(/^The wallet step was not finished/)
    expect(shown.words).toMatch(/A new request can start after \d\d:\d\d\./)
    expect(shown.action).toBe('try-again')
    // Pressed too soon: the account refuses, and the step says when.
    const refused = view(tipsState(reg({ status: 'PREPARED', maxTime }), NOW), {
      status: 'failed',
      code: 'PENDING',
      title: 'Quilltip could not prepare this',
      detail: 'A transaction for this article is still in progress.',
    })
    expect(refused.notice?.text).toMatch(
      /The request from before is still open\. Try again after \d\d:\d\d\./
    )
    expect(refused.action).toBe('try-again')
  })

  it('refused while an earlier request is open and this device’s clock runs ahead: says to try again in a few minutes', () => {
    const refused = view(tipsState(reg(null), NOW), {
      status: 'failed',
      code: 'PENDING',
      title: 'Quilltip could not prepare this',
      detail: 'A transaction for this article is still in progress.',
    })
    expect(refused.notice?.text).toMatch(
      /still open\. Try again in a few minutes\./
    )
  })

  it('names the configured network, and says testnet on the test network', () => {
    expect(stellarNetworkName('TESTNET')).toBe('Stellar testnet')
    expect(stellarNetworkName(undefined)).toBe('Stellar testnet')
    expect(stellarNetworkName('LOCAL')).toMatch(/testnet/)
    expect(stellarNetworkName('MAINNET')).toBe('Stellar mainnet')
    const signing = view({ kind: 'off' }, null, {
      phase: 'signing',
      feeStroops: '100',
      network: stellarNetworkName('MAINNET'),
    })
    expect(signing.words).toMatch(/on Stellar mainnet\.$/)
  })

  it('paused: says why and gives the way to confirm the address, with no action here', () => {
    const shown = view({ kind: 'paused', address: `G${'A'.repeat(51)}WXYZ` })
    expect(shown.words).toMatch(
      /^Paused\. Tips for this article go to GAAA…WXYZ/
    )
    expect(shown.fix).toEqual({
      label: 'Confirm your receiving address',
      href: '/dashboard/wallet',
    })
    expect(shown.action).toBeNull()
  })

  it('on only when the account says registered', () => {
    expect(view({ kind: 'on' }).words).toBe('On. You keep 97.5% of every tip.')
    expect(view({ kind: 'confirming' }).words).not.toMatch(/^On\./)
  })

  it('while signing, says what is signed and the network fee', () => {
    const shown = view({ kind: 'off' }, null, {
      phase: 'signing',
      feeStroops: '120100',
    })
    expect(shown.words).toBe(
      'Approve in your wallet: turn on tips for “The shelf”, paid to GABC…WXYZ. Network fee: 0.01201 XLM on Stellar testnet.'
    )
    expect(shown.busy).toBe(true)
  })

  it('a fee past the ceiling is refused in plain words, and the action is offered again', () => {
    const refused = feeRefusal(String(FEE_CEILING_STROOPS + 1))
    expect(refused).toMatchObject({
      status: 'failed',
      code: 'FEE_ABOVE_CEILING',
    })
    const shown = view({ kind: 'failed' }, refused)
    expect(shown.notice?.text).toBe(
      'It asked for 1.0000001 XLM; this step allows up to 1 XLM. Nothing was signed. Your article is published; tips are off.'
    )
    expect(shown.action).toBe('try-again')
  })

  it('writes fees as XLM', () => {
    expect(formatXlm('100')).toBe('0.00001 XLM')
    expect(formatXlm(10_000_000)).toBe('1 XLM')
    expect(formatXlm('0')).toBe('0 XLM')
  })
})
