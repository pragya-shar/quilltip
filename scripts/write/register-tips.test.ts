// @vitest-environment happy-dom
/**
 * The step that turns tips on, over the suite's own fakes (a wallet that
 * signs with a test key, a network that only pretends): nothing is signed
 * for a wrong account or a fee past the ceiling, a closed picker always
 * settles, and a connection this step made goes when nothing was sent.
 */
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { articleId as chainArticleId, articleRef } from '@/lib/stellar/v2/ids'
import { bytesToHex } from '@/convex/lib/chain/ids'
import { walletPicker } from '@/lib/stellar/v2/wallet-picker'
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import {
  FIXTURE_CORE,
  MOVED,
  OTHER,
  PASSPHRASE,
  WRITER,
} from '../../e2e/fixtures/write/fake-stellar'

vi.mock(
  '@/lib/stellar/v2/wallet-kit',
  () => import('../../e2e/fixtures/write/fake-wallet-kit')
)
vi.mock(
  '@/lib/stellar/v2/chain-runtime',
  () => import('../../e2e/fixtures/write/fake-chain-runtime')
)
const sheets = vi.hoisted(() => {
  const open = new Set<string>()
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach((l) => l())
  return {
    open,
    opened: [] as string[],
    sheetStack: {
      open: (id: string): boolean => {
        open.add(id)
        sheets.opened.push(id)
        emit()
        return true
      },
      close: (id: string) => {
        if (open.delete(id)) emit()
      },
      isOpen: (id: string) => open.has(id),
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  }
})
vi.mock('@/shell/sheetStack', () => ({ sheetStack: sheets.sheetStack }))

import registerTips, {
  LEDGER_READ_MS,
  acceptMove,
  latestLedger,
  proposeMove,
} from '@/components/write/sheets/tips/registerTips'
import { settleChosen } from '@/components/write/sheets/tips/pickerChoice'
import { wallet } from '@/lib/stellar/v2/wallet-kit'

const ARTICLE = 'k7777777777777777777777777777777'

function account(options: { prepared?: Promise<void>; seconds?: number } = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const convex = {
    mutation: async (_ref: unknown, args: Record<string, unknown>) => {
      if ('requestId' in args) {
        calls.push({ name: 'prepare', args })
        await options.prepared
        const ref = articleRef(ARTICLE)
        return {
          submissionId: `s${calls.length}`,
          existing: false,
          kind: 'register',
          contractId: FIXTURE_CORE,
          networkPassphrase: PASSPHRASE,
          maxTime: Math.floor(Date.now() / 1000) + (options.seconds ?? 300),
          signer: WRITER.publicKey(),
          articleKey: bytesToHex(chainArticleId(WRITER.publicKey(), ref)),
          articleRef: bytesToHex(ref),
          author: WRITER.publicKey(),
          contentHash: 'ab'.repeat(32),
          arweaveId: null,
          splits: [],
          newAuthor: null,
          liveUntilLedger: null,
        }
      }
      calls.push({ name: 'txHash' in args ? 'submitted' : 'failed', args })
      return null
    },
  }
  return { convex: convex as never, calls }
}

const setCookie = (name: string, value: string) => {
  document.cookie = `${name}=${value}; path=/`
}
const settle = () => new Promise((r) => setTimeout(r, 30))

/** Chooses a wallet in the picker, as its sheet does. */
async function choose() {
  await vi.waitFor(() => expect(walletPicker.isOpen()).toBe(true))
  walletPicker.resolve(await wallet.connect({ walletId: 'freighter' }))
}

beforeEach(async () => {
  sheets.open.clear()
  sheets.opened.length = 0
  await wallet.disconnect()
  for (const name of ['qt_wallet', 'qt_fee', 'qt_rpc', 'qt_ledger'])
    document.cookie = `${name}=; path=/; max-age=0`
  localStorage.clear()
})
afterEach(() => {
  if (walletPicker.isOpen()) walletPicker.cancel()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('turning tips on', () => {
  it('the wallet sheet closed before its body loads: the step settles, nothing chosen or signed', async () => {
    const { convex, calls } = account()
    const signed = vi.spyOn(wallet, 'signTransaction')
    const step = registerTips({ articleId: ARTICLE, convex, onPhase: () => {} })
    await vi.waitFor(() => expect(walletPicker.isOpen()).toBe(true))
    // Escape or Close while the picker's body is still loading.
    sheets.sheetStack.close('write-wallet')
    await expect(step).resolves.toEqual({ status: 'cancelled' })
    expect(walletPicker.isOpen()).toBe(false)
    expect(signed).not.toHaveBeenCalled()
    expect(calls.map((c) => c.name)).toEqual(['prepare', 'failed'])
  })

  it('a wallet on another account: refused; the connection goes, and the next press opens the picker again', async () => {
    const { convex } = account()
    const signed = vi.spyOn(wallet, 'signTransaction')
    setCookie('qt_wallet', 'other-account')
    const first = registerTips({
      articleId: ARTICLE,
      convex,
      onPhase: () => {},
    })
    await choose()
    await expect(first).resolves.toMatchObject({
      status: 'failed',
      code: 'WRONG_ACCOUNT',
    })
    expect(signed).not.toHaveBeenCalled()
    expect(wallet.getConnection()).toBeNull()
    expect(
      Object.keys(localStorage).filter((k) =>
        k.startsWith('@StellarWalletsKit/')
      )
    ).toEqual([])
    // Try again, with the right wallet: the picker opens again.
    setCookie('qt_wallet', 'approve')
    const second = registerTips({
      articleId: ARTICLE,
      convex,
      onPhase: () => {},
    })
    await choose()
    await expect(second).resolves.toEqual({ status: 'submitted' })
    expect(sheets.opened).toEqual(['write-wallet', 'write-wallet'])
  })

  it('a wallet already connected on another address is not used: the picker opens', async () => {
    const { convex } = account()
    setCookie('qt_wallet', 'other-account')
    await wallet.connect({ walletId: 'freighter' })
    setCookie('qt_wallet', 'approve')
    const step = registerTips({ articleId: ARTICLE, convex, onPhase: () => {} })
    await choose()
    await expect(step).resolves.toEqual({ status: 'submitted' })
    expect(sheets.opened).toEqual(['write-wallet'])
  })

  it('shows the network fee before the wallet is asked', async () => {
    const { convex } = account()
    setCookie('qt_fee', '120000')
    const fees: string[] = []
    const signed = vi.spyOn(wallet, 'signTransaction')
    const step = registerTips({
      articleId: ARTICLE,
      convex,
      onPhase: (phase, detail) => {
        if (phase === 'signing' && detail) {
          fees.push(detail.feeStroops)
          expect(signed).not.toHaveBeenCalled()
        }
      },
    })
    await choose()
    await expect(step).resolves.toEqual({ status: 'submitted' })
    expect(fees).toEqual(['120100'])
  })

  it('a fee past the ceiling is refused in plain words; nothing is signed', async () => {
    const { convex, calls } = account()
    setCookie('qt_fee', String(FEE_CEILING_STROOPS))
    const signed = vi.spyOn(wallet, 'signTransaction')
    const step = registerTips({ articleId: ARTICLE, convex, onPhase: () => {} })
    await choose()
    await expect(step).resolves.toEqual({
      status: 'failed',
      code: 'FEE_ABOVE_CEILING',
      title: 'The network fee is far above normal',
      detail:
        'The Stellar testnet fee for turning on tips for this article is 1.01 XLM right now. Nothing was sent. Try again later.',
    })
    expect(signed).not.toHaveBeenCalled()
    expect(calls.at(-1)).toMatchObject({
      name: 'failed',
      args: { detail: 'fee_above_ceiling' },
    })
    await settle()
    expect(wallet.getConnection()).toBeNull()
  })
  it('a fee past the ceiling stops before the step asks for the wallet’s approval', async () => {
    const { convex, calls } = account()
    setCookie('qt_fee', '334912245')
    const phases: string[] = []
    const signed = vi.spyOn(wallet, 'signTransaction')
    const step = registerTips({
      articleId: ARTICLE,
      convex,
      onPhase: (phase) => phases.push(phase),
    })
    await choose()
    await expect(step).resolves.toMatchObject({
      status: 'failed',
      code: 'FEE_ABOVE_CEILING',
    })
    expect(phases).not.toContain('signing')
    expect(signed).not.toHaveBeenCalled()
    expect(calls.at(-1)).toMatchObject({
      name: 'failed',
      args: { reason: 'simulation_failed', detail: 'fee_above_ceiling' },
    })
  })
})

describe('leaving, and what the wallet hands back', () => {
  const kitKeys = () =>
    Object.keys(localStorage).filter((k) => k.startsWith('@StellarWalletsKit/'))

  it('leaving while the request is prepared: the picker never opens', async () => {
    let ready!: () => void
    const { convex } = account({
      prepared: new Promise<void>((resolve) => (ready = resolve)),
    })
    const leave = new AbortController()
    const step = registerTips({
      articleId: ARTICLE,
      convex,
      onPhase: () => {},
      signal: leave.signal,
    })
    await settle()
    leave.abort()
    ready()
    await expect(step).resolves.toEqual({ status: 'cancelled' })
    expect(sheets.opened).toEqual([])
    expect(walletPicker.isOpen()).toBe(false)
  })

  it('leaving while the request is prepared, a wallet already connected: it is never asked to sign', async () => {
    let ready!: () => void
    const { convex, calls } = account({
      prepared: new Promise<void>((resolve) => (ready = resolve)),
    })
    await wallet.connect({ walletId: 'freighter' })
    const signed = vi.spyOn(wallet, 'signTransaction')
    const leave = new AbortController()
    const step = registerTips({
      articleId: ARTICLE,
      convex,
      onPhase: () => {},
      signal: leave.signal,
    })
    await settle()
    leave.abort()
    ready()
    await expect(step).resolves.toEqual({ status: 'cancelled' })
    expect(signed).not.toHaveBeenCalled()
    expect(calls.some((c) => c.name === 'submitted')).toBe(false)
  })

  it('leaving while the picker is open: it closes, nothing chosen', async () => {
    const { convex } = account()
    const leave = new AbortController()
    const step = registerTips({
      articleId: ARTICLE,
      convex,
      onPhase: () => {},
      signal: leave.signal,
    })
    await vi.waitFor(() => expect(walletPicker.isOpen()).toBe(true))
    leave.abort()
    await expect(step).resolves.toEqual({ status: 'cancelled' })
    expect(walletPicker.isOpen()).toBe(false)
  })

  it('the picker closed while the wallet is still answering: its connection goes', async () => {
    const { convex } = account()
    const step = registerTips({ articleId: ARTICLE, convex, onPhase: () => {} })
    await vi.waitFor(() => expect(walletPicker.isOpen()).toBe(true))
    // The sheet's choose(): the wallet is asked; the writer closes first.
    const connecting = wallet.connect({ walletId: 'freighter' })
    sheets.sheetStack.close('write-wallet')
    await expect(step).resolves.toEqual({ status: 'cancelled' })
    expect(
      await settleChosen(await connecting, () => wallet.disconnect())
    ).toBe(false)
    expect(wallet.getConnection()).toBeNull()
    expect(kitKeys()).toEqual([])
  })

  it('a wallet sheet that cannot open: the step settles at once', async () => {
    const { convex } = account()
    const open = vi
      .spyOn(sheets.sheetStack, 'open')
      .mockImplementation(() => false)
    await expect(
      registerTips({ articleId: ARTICLE, convex, onPhase: () => {} })
    ).resolves.toEqual({ status: 'cancelled' })
    expect(open).toHaveBeenCalled()
    expect(walletPicker.isOpen()).toBe(false)
  })

  it('a picker left open past the request’s time bound closes; the wallet is not asked', async () => {
    // The clock is the test's: the picker opens however long loading takes
    // on a busy machine, and only then does time pass the bound.
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
      shouldAdvanceTime: true,
    })
    const { convex } = account({ seconds: 60 })
    const signed = vi.spyOn(wallet, 'signTransaction')
    const step = registerTips({ articleId: ARTICLE, convex, onPhase: () => {} })
    await vi.waitFor(() => expect(walletPicker.isOpen()).toBe(true), {
      timeout: 8_000,
    })
    await vi.advanceTimersByTimeAsync(61_000)
    await expect(step).resolves.toMatchObject({
      status: 'failed',
      code: 'TIMED_OUT',
    })
    expect(walletPicker.isOpen()).toBe(false)
    expect(signed).not.toHaveBeenCalled()
  }, 15_000)

  it('a wallet that changes the request before signing: nothing is sent', async () => {
    const { convex, calls } = account()
    setCookie('qt_wallet', 'tamper')
    const step = registerTips({ articleId: ARTICLE, convex, onPhase: () => {} })
    await choose()
    await expect(step).resolves.toMatchObject({
      status: 'failed',
      code: 'ENVELOPE_CHANGED',
    })
    expect(calls.some((c) => c.name === 'submitted')).toBe(false)
    expect(calls.at(-1)).toMatchObject({
      name: 'failed',
      args: { detail: 'envelope_changed' },
    })
  })

  it('a wallet refused after signing (it cannot report its network): the words say nothing was sent', async () => {
    const { convex, calls } = account()
    setCookie('qt_wallet', 'unreadable')
    const step = registerTips({ articleId: ARTICLE, convex, onPhase: () => {} })
    await choose()
    const result = await step
    expect(result).toMatchObject({ status: 'failed' })
    expect((result as { detail: string }).detail).toMatch(/Nothing was sent\.$/)
    expect(calls.some((c) => c.name === 'submitted')).toBe(false)
  })
})

describe('moving a paused article', () => {
  const NOT_PREPARED = {
    status: 'failed',
    code: 'SERVER',
    title: 'Quilltip could not prepare this',
    detail: 'Check your connection and try again. Nothing was sent.',
  }

  /** The account's answer to the first step: a proposal to `newAuthor`,
   * or its refusal. */
  function moveAccount(
    o: { newAuthor?: string; refusal?: { code: string; message: string } } = {}
  ) {
    const calls: { name: string; args: Record<string, unknown> }[] = []
    const convex = {
      mutation: async (_ref: unknown, args: Record<string, unknown>) => {
        if (!('requestId' in args)) {
          calls.push({ name: 'txHash' in args ? 'submitted' : 'failed', args })
          return null
        }
        calls.push({ name: 'prepare', args })
        if (o.refusal) throw new ConvexError(o.refusal)
        const ref = articleRef(ARTICLE)
        return {
          submissionId: 's1',
          existing: false,
          kind: 'author_propose',
          contractId: FIXTURE_CORE,
          networkPassphrase: PASSPHRASE,
          maxTime: Math.floor(Date.now() / 1000) + 300,
          signer: WRITER.publicKey(),
          articleKey: bytesToHex(chainArticleId(WRITER.publicKey(), ref)),
          articleRef: bytesToHex(ref),
          author: WRITER.publicKey(),
          contentHash: 'ab'.repeat(32),
          arweaveId: null,
          splits: [],
          newAuthor: o.newAuthor ?? MOVED.publicKey(),
          liveUntilLedger: 100 + 7 * 17_280,
        }
      },
    }
    return { convex: convex as never, calls }
  }

  /** The step's result, or word that it went on to ask for a wallet. One
   * wait that always ends: none is left running into the next test. */
  async function resultOrPicker(step: Promise<unknown>) {
    const results: unknown[] = []
    void step.then((result) => results.push(result))
    await vi.waitFor(() =>
      expect(results.length > 0 || walletPicker.isOpen()).toBe(true)
    )
    return results.length > 0 ? results[0] : 'the picker opened'
  }

  it('a proposal prepared for another address than the page showed: refused before any wallet is asked', async () => {
    const { convex, calls } = moveAccount({ newAuthor: OTHER.publicKey() })
    const signed = vi.spyOn(wallet, 'signTransaction')
    const step = proposeMove({
      articleId: ARTICLE,
      convex,
      onPhase: () => {},
      to: MOVED.publicKey(),
    })
    expect(await resultOrPicker(step)).toEqual(NOT_PREPARED)
    expect(calls).toMatchObject([
      {
        name: 'prepare',
        args: { newAuthor: MOVED.publicKey(), currentLedger: 100 },
      },
    ])
    expect(sheets.opened).toEqual([])
    expect(signed).not.toHaveBeenCalled()
  })

  it('a proposal prepared for the address the page showed goes on to the wallet', async () => {
    const { convex } = moveAccount()
    const step = proposeMove({
      articleId: ARTICLE,
      convex,
      onPhase: () => {},
      to: MOVED.publicKey(),
    })
    expect(await resultOrPicker(step)).toBe('the picker opened')
    sheets.sheetStack.close('write-wallet')
    await expect(step).resolves.toEqual({ status: 'cancelled' })
  })

  it('a proposal at a fee past the ceiling names the move; nothing is signed', async () => {
    setCookie('qt_fee', '334912245')
    const { convex, calls } = moveAccount()
    const signed = vi.spyOn(wallet, 'signTransaction')
    const step = proposeMove({
      articleId: ARTICLE,
      convex,
      onPhase: () => {},
      to: MOVED.publicKey(),
    })
    await choose()
    await expect(step).resolves.toEqual({
      status: 'failed',
      code: 'FEE_ABOVE_CEILING',
      title: 'The network fee is far above normal',
      detail:
        'The Stellar testnet fee for moving this article’s tips is 33.5 XLM right now. Nothing was sent. Try again later.',
    })
    expect(signed).not.toHaveBeenCalled()
    expect(calls.at(-1)).toMatchObject({
      name: 'failed',
      args: { reason: 'simulation_failed', detail: 'fee_above_ceiling' },
    })
  })

  it('a wallet for earnings changed on another device: said in the step’s own words, and no wallet is asked', async () => {
    const { convex } = moveAccount({
      refusal: { code: 'WALLET_CHANGED', message: 'The account’s own words.' },
    })
    const signed = vi.spyOn(wallet, 'signTransaction')
    const step = proposeMove({
      articleId: ARTICLE,
      convex,
      onPhase: () => {},
      to: MOVED.publicKey(),
    })
    expect(await resultOrPicker(step)).toEqual({
      status: 'failed',
      code: 'WALLET_CHANGED',
      title: 'Your wallet for earnings changed',
      detail:
        'Reload this page to see your current wallet, then try again. Nothing was sent.',
    })
    expect(sheets.opened).toEqual([])
    expect(signed).not.toHaveBeenCalled()
  })

  describe('the network’s latest ledger', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })

    it('a read that answers leaves no timer behind', async () => {
      await expect(latestLedger()).resolves.toBe(100)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a read that never answers fails at its time bound, not before', async () => {
      setCookie('qt_ledger', 'never')
      let outcome = 'pending'
      latestLedger().then(
        () => (outcome = 'answered'),
        (error: Error) => (outcome = error.message)
      )
      await vi.advanceTimersByTimeAsync(LEDGER_READ_MS - 1)
      expect(outcome).toBe('pending')
      await vi.advanceTimersByTimeAsync(1)
      expect(outcome).toBe('The ledger read ran out of time')
      expect(vi.getTimerCount()).toBe(0)
    })

    for (const [name, move] of [
      ['a proposal', proposeMove],
      ['an acceptance', acceptMove],
    ] as const)
      it(`${name} whose ledger read never answers: it ends at the bound as a failed read does, and nothing is asked of the account or a wallet`, async () => {
        setCookie('qt_ledger', 'never')
        const { convex, calls } = moveAccount()
        const signed = vi.spyOn(wallet, 'signTransaction')
        let result: unknown = 'pending'
        void move({
          articleId: ARTICLE,
          convex,
          onPhase: () => {},
          to: MOVED.publicKey(),
        }).then((r) => (result = r))
        await vi.advanceTimersByTimeAsync(LEDGER_READ_MS - 1)
        expect(result).toBe('pending')
        await vi.advanceTimersByTimeAsync(1)
        expect(result).toEqual(NOT_PREPARED)
        expect(calls).toEqual([])
        expect(sheets.opened).toEqual([])
        expect(signed).not.toHaveBeenCalled()
      })
  })
})
