/**
 * The live wallet tip at a network fee far above normal: the tip runner
 * stopped before the wallet (lib/stellar/v2/tip-actions.ts, tested with its
 * fake network in scripts/stellar/v2-tip-client.test.ts); the bar says why
 * in one sentence, and its one way on is Keep reading.
 */
import { describe, expect, it, vi } from 'vitest'

const tip = vi.hoisted(() => ({
  result: null as unknown,
  recorded: [] as unknown[],
}))
vi.mock('@/lib/stellar/v2/chain-runtime', () => ({
  v2Runtime: () => ({ config: {}, server: {} }),
}))
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({
  wallet: {
    getConnection: () => ({ address: 'GREADER' }),
    signTransaction: () => {
      throw new Error('The wallet was asked')
    },
  },
}))
vi.mock('@/lib/stellar/v2/tip-actions', () => ({
  runTip: async (deps: {
    recordSendFailed: (id: string, reason: string) => Promise<void>
  }) => {
    await deps.recordSendFailed('sub-1', 'simulation_failed')
    return tip.result
  },
}))

import { createLiveWalletTipServices } from '@/lib/walletTip/live'
import { wayAfter, WORDS } from '@/lib/walletTip/words'

const convex = {
  mutation: async (_ref: unknown, args: unknown) => {
    tip.recorded.push(args)
    return null
  },
}

function pay() {
  return createLiveWalletTipServices(convex as never).pay({
    request: {
      articleId: 'a1',
      articleSlug: 'an-article',
      amountCents: 100,
      line: null,
      payee: null,
      reader: null,
    },
    requestId: 'wt-1',
    observerKey: 'k'.repeat(64),
    address: 'GREADER',
    onPrepared: () => {},
    onSigning: () => {
      throw new Error('The wallet was asked')
    },
    onSent: () => {},
  })
}

const stopped = (feeStroops?: string) => ({
  kind: 'stopped',
  prepared: { submissionId: 'sub-1', items: [] },
  view: {
    show: { kind: 'failed', failure: { title: 't', detail: 'd' } },
    record: { reason: 'simulation_failed', detail: 'fee_above_ceiling' },
  },
  ...(feeStroops ? { feeStroops } : {}),
})

describe('a wallet tip at a network fee far above normal', () => {
  it('says so in one sentence, with Keep reading as the way on', async () => {
    tip.result = stopped('334912345')
    tip.recorded.length = 0
    const result = await pay()
    expect(result).toEqual({
      kind: 'not-sent',
      submissionId: null,
      message:
        'The Stellar testnet fee for this tip is 33.5 XLM right now, far above normal. Nothing was sent. Try again later.',
      way: 'leave',
    })
    // Its words alone would offer Try again: the way travels with them.
    expect(wayAfter((result as { message: string }).message)).toBe('again')
    // The record is closed as a failed simulation, so a later tip works.
    expect(tip.recorded).toEqual([
      {
        submissionId: 'sub-1',
        observerKey: 'k'.repeat(64),
        reason: 'simulation_failed',
      },
    ])
  })

  it('keeps the plain words for any other stop', async () => {
    tip.result = stopped()
    expect(await pay()).toEqual({
      kind: 'not-sent',
      submissionId: null,
      message: WORDS.failed,
    })
  })
})
