/**
 * What taking money out says about its network fee: a sentence of its own
 * above 1 XLM and only when the reader's wallet pays, the sentence for a
 * fee as large as the withdrawal, and the stop for a wallet that cannot
 * pay it.
 */
import { describe, expect, it } from 'vitest'
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import type { StepFailure } from '@/lib/addMoney/services'
import { withdrawFailureView } from '@/lib/pocket/balanceWithdraw'
import { claimFailureView } from '@/lib/pocket/claim'
import { startFailureView } from '@/lib/pocket/startWithdrawal'
import {
  feeOverWords,
  withdrawalFeeWords,
  type WithdrawalStep,
} from '@/lib/pocket/withdrawalFee'

const STEPS: WithdrawalStep[] = ['earnings', 'balance', 'start', 'end']
const wallet = (stroops: string) => ({ stroops, paidBy: 'wallet' as const })

describe('a network fee far above normal', () => {
  it.each([
    [
      'earnings',
      'The Stellar testnet fee for this withdrawal is 7.52 XLM right now, far above normal. If you wait, your earnings stay here.',
    ],
    [
      'balance',
      'The Stellar testnet fee for this withdrawal is 7.52 XLM right now, far above normal. If you wait, your money stays in your balance, and tipping from it stays paused.',
    ],
    [
      'start',
      'The Stellar testnet fee to start this withdrawal is 7.52 XLM right now, far above normal. Your wallet pays a network fee again when you withdraw. If you wait, your balance stays as it is.',
    ],
    [
      'end',
      'The Stellar testnet fee to end this withdrawal is 7.52 XLM right now, far above normal. If you wait, the withdrawal stays open.',
    ],
  ] as const)('%s says the fee and what waiting keeps', (step, words) => {
    expect(withdrawalFeeWords(step, wallet('75162114'))).toBe(words)
  })

  it('says nothing at exactly 1 XLM or under it, and speaks one stroop above', () => {
    for (const step of STEPS) {
      for (const stroops of ['0', '187654', FEE_CEILING_STROOPS.toString()])
        expect(withdrawalFeeWords(step, wallet(stroops)), step).toBeNull()
      expect(
        withdrawalFeeWords(
          step,
          wallet((FEE_CEILING_STROOPS + BigInt(1)).toString())
        ),
        step
      ).toContain('1.01 XLM right now, far above normal')
    }
  })

  it('says nothing when Quilltip pays: it costs the reader nothing', () => {
    for (const step of STEPS)
      expect(
        withdrawalFeeWords(step, { stroops: '75162114', paidBy: 'quilltip' }),
        step
      ).toBeNull()
  })
})

describe('a fee as large as the withdrawal', () => {
  it('is said from the same amount up, and only when the wallet pays', () => {
    const words = 'The network fee is as much as this amount or more.'
    expect(feeOverWords(wallet('100'), '101')).toBeNull()
    expect(feeOverWords(wallet('101'), '101')).toBe(words)
    expect(feeOverWords(wallet('102'), '101')).toBe(words)
    expect(
      feeOverWords({ stroops: '102', paidBy: 'quilltip' }, '101')
    ).toBeNull()
  })
})

describe('a fee or a wallet the network cannot answer for', () => {
  it('says so, and that nothing was sent', () => {
    for (const view of [
      claimFailureView,
      withdrawFailureView,
      startFailureView,
    ]) {
      expect(view({ kind: 'no-account' })).toEqual({
        body: 'Your wallet has no account on Stellar testnet yet, so it cannot pay the network fee. Nothing was sent. Add test XLM to it, then try again.',
        action: 'try-again',
      })
      expect(view({ kind: 'fee-unread' })).toEqual({
        body: 'Quilltip could not read the Stellar testnet fee. Nothing was sent. Try again.',
        action: 'try-again',
      })
    }
  })
})

describe('a fee that no transaction can carry', () => {
  const most: StepFailure = {
    kind: 'fee-too-high',
    feeStroops: '4605604483',
    ceilingStroops: '4294967295',
  }

  it('is told as a fee, never as a wallet or a network that failed', () => {
    for (const [view, part] of [
      [claimFailureView(most), 'for this withdrawal'],
      [withdrawFailureView(most), 'for this withdrawal'],
      [withdrawFailureView(most, undefined, true), 'to end this withdrawal'],
      [startFailureView(most), 'to start this withdrawal'],
    ] as const)
      expect(view).toEqual({
        body: `The Stellar testnet fee ${part} is 460.57 XLM right now, far above normal. Nothing was sent. Try again later.`,
        action: 'try-again',
      })
  })
})

describe('a wallet that cannot pay the fee', () => {
  const short = (feeStroops: string, spendable: string): StepFailure => ({
    kind: 'fee-short',
    feeStroops,
    spendable,
  })
  const usual = short('187654', '43210')
  const far = short('75162114', '32000000')

  it('is told both figures and that nothing was sent, in every sheet', () => {
    for (const view of [claimFailureView, withdrawFailureView]) {
      expect(view(usual)).toEqual({
        body: 'The Stellar testnet fee for this withdrawal is 0.02 XLM. Your wallet can spend 0.004321 XLM after Stellar’s reserve. Nothing was sent. Add test XLM to your wallet, then try again.',
        action: 'try-again',
      })
      expect(view(far)?.body).toBe(
        'The Stellar testnet fee for this withdrawal is 7.52 XLM right now, far above normal. Your wallet can spend 3.2 XLM after Stellar’s reserve. Nothing was sent. Add test XLM to your wallet, or try again later.'
      )
    }
    for (const [view, part] of [
      [startFailureView(usual), 'to start this withdrawal'],
      [withdrawFailureView(usual, undefined, true), 'to end this withdrawal'],
    ] as const)
      expect(view?.body).toBe(
        `The Stellar testnet fee ${part} is 0.02 XLM. Your wallet can spend 0.004321 XLM after Stellar’s reserve. Nothing was sent. Add test XLM to your wallet, then try again.`
      )
  })

  it('never states two figures that contradict the sentence', () => {
    // One stroop short: the fee is rounded up, what is there is not rounded.
    for (const fee of ['187654', '10000000', '10000001', '75162114']) {
      const there = (BigInt(fee) - BigInt(1)).toString()
      const body = claimFailureView(short(fee, there))!.body
      const [asked, spend] = [...body.matchAll(/([\d.]+) XLM/g)].map((m) =>
        Number(m[1])
      )
      expect(spend, body).toBeLessThan(asked!)
    }
  })
})
