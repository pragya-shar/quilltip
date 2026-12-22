/**
 * What "Your earnings" says under its figures after a wallet change, in
 * every state the fixture shows: three amounts (nothing arrived, earnings
 * with no balance, earnings), four earlier-wallet answers, and both account
 * kinds. Each line is held to what the data proves: which wallet each
 * registered article pays, never how much of the figure is whose.
 */
import { describe, expect, it } from 'vitest'
import type { EarningsView } from '../../lib/payments/types'
import {
  earlierWallet,
  passkeyWithdrawalLater,
  walletCollect,
  walletCollectFee,
  walletCollectGuidance,
  walletCollectLater,
} from '../../lib/pocket/withdrawal'
import { scenario } from '../../e2e/fixtures/pocket/scenarios'

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)
const WRITER = 'GABC' + 'X'.repeat(48) + 'WXYZ'
const PASSKEY = 'CABC' + 'X'.repeat(48) + 'WXYZ'
const OLD = 'GOLD' + 'A'.repeat(48) + 'WXYZ'
const old = 'GOLD…WXYZ'

/** As the Pocket fixture's `?earlier=`. */
const WALLETS = {
  old: { earlier: OLD, current: false, complete: true },
  mixed: { earlier: OLD, current: true, complete: true },
  partial: { earlier: null, current: false, complete: false },
  'partial-old': { earlier: OLD, current: false, complete: false },
} as const
const AMOUNTS = ['none', 'writer-zero', 'ready'] as const

/** The lines EarningsSection shows with Quilltip's withdrawal off: its
 * guidance, then the earlier-wallet line. */
function lines(
  amount: (typeof AMOUNTS)[number],
  earlierKey: keyof typeof WALLETS,
  passkey: boolean
) {
  const earnings: EarningsView = {
    ...scenario(amount, NOW, 'writer').earnings,
    wallets: WALLETS[earlierKey],
  }
  const collect = walletCollect({
    latest: { state: 'off' },
    walletAddress: passkey ? PASSKEY : WRITER,
    passkey,
    earnings,
  })
  const earlier = earlierWallet(earnings, collect === 'collect')
  const guidance = passkey
    ? passkeyWithdrawalLater
    : collect
      ? walletCollectGuidance(collect, earlier)
      : null
  return {
    collect,
    arrived: (earnings.available?.cents ?? 0) > 0,
    text: [guidance, earlier?.line].filter(Boolean) as string[],
  }
}

const held = `Articles still set up for ${old}, a wallet you used before, keep their tips held for that wallet, as does any balance you added from it. Change your wallet back to ${old} to withdraw them. To resume tips on an article you still publish, move it to your current wallet from its tips step, or change your wallet back to ${old}.`
const takes =
  'Withdraw takes only what your wallet now can collect, and shows that amount before you sign.'
const shared = (withdraw: boolean) =>
  `Articles still set up for ${old}, a wallet you used before, keep their tips held for that wallet.${withdraw ? ` ${takes}` : ''} Change your wallet back to ${old} to withdraw those tips. To resume tips on an article you still publish, move it to your current wallet from its tips step, or change your wallet back to ${old}.`
const unchecked = (withdraw: boolean) =>
  `Pocket did not check all of your articles for a wallet you used before. If one is still set up for an earlier wallet, its tips stay held for that wallet.${withdraw ? ` ${takes}` : ''}`

describe('the earnings lines after a wallet change', () => {
  for (const amount of AMOUNTS)
    for (const earlierKey of Object.keys(WALLETS) as (keyof typeof WALLETS)[])
      for (const passkey of [false, true])
        it(`${amount}, ${earlierKey}, ${passkey ? 'passkey account' : 'wallet account'}: says only what the rows prove`, () => {
          const { collect, arrived, text } = lines(amount, earlierKey, passkey)
          const all = text.join(' ')
          // The figure is never divided between wallets, and no reader
          // balance is said to be part of it.
          expect(all).not.toMatch(/part of what arrived/i)
          expect(all).not.toMatch(/the rest/)
          // A deleted or unpublished article takes no tips again.
          expect(all).not.toMatch(/resume those articles/)
          expect(all).not.toMatch(/resume tips on the articles/)
          if (earlierKey !== 'old') expect(all).not.toMatch(/balance you added/)
          // A named earlier wallet comes with both ways to resume an
          // article's tips: its tips step, or changing back.
          if (earlierKey !== 'partial')
            expect(all).toMatch(
              /move it to your current wallet from its tips step, or change your wallet back to GOLD…WXYZ\./
            )
          // What Withdraw takes is said only beside a Withdraw button.
          expect(all.includes(takes)).toBe(collect === 'collect')
          if (passkey) {
            expect(collect).toBeNull()
            expect(text[0]).toBe(passkeyWithdrawalLater)
          }
          // Withdraw is offered exactly when money arrived and an article
          // may pay this wallet.
          if (!passkey)
            expect(collect).toBe(
              earlierKey === 'old' ? 'earlier' : arrived ? 'collect' : 'nothing'
            )
          const withdraw = collect === 'collect'
          const earlierLine = {
            old: held,
            mixed: shared(withdraw),
            'partial-old': shared(withdraw),
            partial: unchecked(withdraw),
          }[earlierKey]
          expect(text.at(-1)).toBe(earlierLine)
          if (!passkey)
            expect(text.slice(0, -1)).toEqual(
              collect === 'earlier'
                ? []
                : collect === 'nothing'
                  ? [walletCollectLater]
                  : [walletCollectFee]
            )
        })

  it('reads amounts in all three: nothing arrived, and arrived in the other two', () => {
    expect(
      AMOUNTS.map((amount) => lines(amount, 'mixed', false).arrived)
    ).toEqual([false, true, true])
  })
})
