import { ConvexError } from 'convex/values'
import { expect, it, vi } from 'vitest'
import { ownershipFailureMessage } from '@/hooks/useWalletOwnership'
import { asStep } from '@/lib/addMoney/live/services'
import { ADD_MONEY_LATER } from '@/lib/pocket/addMoneyWay'
import { asLinkFailure, linkFailureView } from '@/lib/pocket/earningsWallet'
import {
  ownershipErrorMessage,
  proveWalletOwnership,
  WalletOwnershipError,
} from '@/lib/stellar/v2/wallet-ownership'

vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))

it.each(['challenge', 'verification'])(
  'explains a first gift still opening at %s without asking the wallet again',
  async (at) => {
    const reason = 'PRACTICE_ACCOUNT_OPENING'
    const detail =
      'Your wallet can’t be linked while Quilltip opens your account. Once it opens, your account uses its own address, so no wallet is linked. If it can’t be opened, you can link your wallet then.'
    const wallet = {
      getConnection: () => ({ address: 'wallet' }),
      signMessage: vi.fn(async () => ({ signedMessage: 'signed' })),
      signTransaction: vi.fn(),
    }
    const verifyChallenge = vi.fn(async () => ({ ok: false as const, reason }))
    const error = await proveWalletOwnership({
      wallet,
      origin: 'http://localhost:3000',
      async createChallenge() {
        if (at === 'challenge') throw new ConvexError(reason)
        return {
          challengeId: 'id',
          message: 'proof',
          transactionXdr: 'unused',
          networkPassphrase: 'testnet',
          expiresAt: Date.now() + 60_000,
        }
      },
      verifyChallenge,
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WalletOwnershipError)
    expect(error).toMatchObject({ reason })
    expect(wallet.signMessage).toHaveBeenCalledTimes(at === 'challenge' ? 0 : 1)
    expect(verifyChallenge).toHaveBeenCalledTimes(at === 'challenge' ? 0 : 1)
    expect(wallet.signTransaction).not.toHaveBeenCalled()
    // The title says what is under way, the detail what it means for the
    // wallet: read one after the other, they say nothing twice.
    expect(ownershipFailureMessage(error)).toEqual({
      title: 'Your account is still opening',
      detail,
    })
    const step = asStep(error)
    expect(step.failure).toEqual({ kind: 'refused', message: detail })
    expect(linkFailureView(asLinkFailure(step))?.body).toBe(detail)
  }
)

it('an account with an address of its own is told that no wallet is linked, and never to send money there', () => {
  const said = ownershipErrorMessage('ADDRESS_IS_ACCOUNT')
  expect(said).toEqual({
    title: 'Your account already has its address',
    detail:
      'Your passkey made a Stellar address for this account, so no wallet is linked. Adding your own money comes later.',
  })
  // Pocket's own sentence for the same reader: the two never disagree.
  expect(said.detail).toContain(ADD_MONEY_LATER)
})
