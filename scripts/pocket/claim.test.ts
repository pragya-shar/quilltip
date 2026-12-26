import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { money } from '../../lib/payments/money'
import type { EarningsView } from '../../lib/payments/types'
import { StepError } from '../../lib/addMoney/services'
import {
  NO_ANSWER,
  SENT_CLAIM_KEY,
  SERVER_WITHDRAWAL_ON,
  approveWhileOff,
  bounded,
  CANCELLED_AND_PAID,
  STILL_CHECKING_EARNINGS,
  claimFailureView,
  claimOutcomeView,
  clearSentClaim,
  collectedAt,
  collectedSince,
  noteSentClaim,
  peekSentClaim,
  rememberCollected,
  sendNotedClaim,
  sentClaim,
  type NoteStorage,
} from '../../lib/pocket/claim'
import { within } from '../../lib/pocket/askNetwork'
import {
  SENT_WITHDRAWAL_KEY,
  clearSentWithdrawal,
  noteSentWithdrawal,
  peekSentWithdrawal,
  sentWithdrawal,
} from '../../lib/pocket/balanceWithdraw'
import {
  earlierWallet,
  earningsStayHere,
  walletCollect,
  withdrawalLater,
} from '../../lib/pocket/withdrawal'

const WRITER = 'GABC' + 'X'.repeat(48) + 'WXYZ'
const OTHER = 'GDEF' + 'X'.repeat(48) + 'QRST'
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)
const MAX_TIME = Math.floor(NOW / 1000) + 300

function memory(): NoteStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

function earned(available: string, collected = '0'): EarningsView {
  return {
    status: 'ready',
    pending: money(0),
    available: money(available === '0' ? 0 : 1365),
    collected: money(0),
    total: money(1365),
    onHold: money(0),
    notPaid: money(0),
    counts: { pending: 0, onHold: 0, notPaid: 0, settled: 3 },
    lagging: false,
    oldestPendingAt: null,
    exact: { token: 'XLM', available, collected },
    asOf: null,
    isWriter: true,
  }
}

describe('who is offered the wallet withdrawal', () => {
  const base = {
    latest: { state: 'off' as const },
    walletAddress: WRITER,
    passkey: false as boolean | null,
    earnings: earned('136500000'),
  }

  it('offers it to a classic wallet account with earnings while Quilltip withdrawal is off', () => {
    expect(walletCollect(base)).toBe('collect')
  })

  it('says nothing is ready, with no control, when the contract has nothing yet', () => {
    expect(walletCollect({ ...base, earnings: earned('0') })).toBe('nothing')
  })

  it('offers any amount above zero, as the contract pays any amount above zero', () => {
    expect(walletCollect({ ...base, earnings: earned('1') })).toBe('collect')
  })

  it.each([
    ['ready', 'Quilltip withdraws instead'],
    ['not_eligible', 'the server refuses'],
    ['nothing_ready', 'the server reads nothing'],
    ['sending', 'a server withdrawal is on its way'],
    ['checking', 'a server withdrawal is being checked'],
    ['received', 'a server withdrawal was received'],
    ['claimed_elsewhere', 'a server withdrawal found it collected'],
    ['not_sent', 'a server withdrawal was not sent'],
    ['unconfirmed', 'a server withdrawal was not confirmed'],
  ] as const)(
    'offers nothing while the server state is %s (%s)',
    (state, reason) => {
      expect(walletCollect({ ...base, latest: { state } }), reason).toBeNull()
    }
  )

  it('offers nothing while the server state is not read yet', () => {
    expect(walletCollect({ ...base, latest: undefined })).toBeNull()
  })

  it('offers nothing to a passkey account, or while that is not known', () => {
    expect(walletCollect({ ...base, passkey: true })).toBeNull()
    expect(walletCollect({ ...base, passkey: null })).toBeNull()
    expect(
      walletCollect({ ...base, walletAddress: 'C' + WRITER.slice(1) })
    ).toBeNull()
  })

  it('offers nothing with no linked wallet, or while it loads', () => {
    expect(walletCollect({ ...base, walletAddress: null })).toBeNull()
    expect(walletCollect({ ...base, walletAddress: undefined })).toBeNull()
  })

  it('offers nothing while the earnings are not read', () => {
    expect(
      walletCollect({
        ...base,
        earnings: { ...earned('5'), status: 'loading' },
      })
    ).toBeNull()
  })

  it('promises no way to an account with no wallet', () => {
    expect(withdrawalLater).not.toMatch(/comes later|withdraw with/i)
    expect(earningsStayHere).not.toMatch(/wallet|withdraw/i)
  })
})

describe('a wallet the writer changed from', () => {
  const OLD = 'GOLD' + 'X'.repeat(48) + 'WXYZ'
  const at = (wallets: EarningsView['wallets']) => ({
    ...earned('136500000'),
    wallets,
  })
  const base = {
    latest: { state: 'off' as const },
    walletAddress: WRITER,
    passkey: false as boolean | null,
  }

  it('says nothing when every article was checked and none pays one', () => {
    const earnings = at({ earlier: null, current: true, complete: true })
    expect(earlierWallet(earnings, true)).toBeNull()
    expect(walletCollect({ ...base, earnings })).toBe('collect')
  })

  it('past the check, says not every article was checked, names none, and leaves Withdraw as it is', () => {
    const earnings = at({ earlier: null, current: true, complete: false })
    expect(earlierWallet(earnings, true)).toMatchObject({ kind: 'unchecked' })
    expect(earlierWallet(earnings, true)?.line).toMatch(
      /^Pocket did not check all of your articles for a wallet you used before\./
    )
    expect(earlierWallet(earnings, true)?.line).not.toMatch(/…/)
    expect(walletCollect({ ...base, earnings })).toBe('collect')
  })

  it('offers no withdrawal when every article pays it', () => {
    const earnings = at({ earlier: OLD, current: false, complete: true })
    expect(earlierWallet(earnings, false)).toMatchObject({ kind: 'held' })
    expect(earlierWallet(earnings, false)?.line).toContain('GOLD…WXYZ')
    expect(walletCollect({ ...base, earnings })).toBe('earlier')
  })

  it('says what Withdraw takes wherever Withdraw stays offered beside it', () => {
    for (const wallets of [
      { earlier: OLD, current: true, complete: true },
      { earlier: OLD, current: false, complete: false },
      { earlier: OLD, current: true, complete: false },
    ]) {
      const earnings = at(wallets)
      expect(walletCollect({ ...base, earnings })).toBe('collect')
      expect(earlierWallet(earnings, true)).toMatchObject({ kind: 'shared' })
      expect(earlierWallet(earnings, true)?.line).toMatch(
        /^Articles still set up for GOLD…WXYZ.*Withdraw takes only what your wallet now can collect/
      )
      expect(earlierWallet(earnings, false)?.line).not.toMatch(
        /Withdraw takes only/
      )
    }
  })
})

describe('the read back of a confirmed claim', () => {
  it('reports only growth over the figure at the press', () => {
    expect(collectedSince(earned('0', '136500000'), '0')).toBe('136500000')
    expect(collectedSince(earned('0', '10'), '10')).toBeNull()
    expect(collectedSince(earned('0', '5'), '10')).toBeNull()
  })

  it('waits while the earnings are not read', () => {
    expect(
      collectedSince({ ...earned('0', '99'), status: 'loading' }, '0')
    ).toBeNull()
    expect(collectedSince({ ...earned('0'), exact: null }, '0')).toBeNull()
  })

  it('keeps the figure at the press in this page only, by hash', () => {
    rememberCollected('hash-a', '42')
    expect(collectedAt('hash-a')).toBe('42')
    expect(collectedAt('hash-b')).toBeNull()
  })
})

describe('the note of a sent claim', () => {
  // The in-page copy outlives a test: forget it first.
  beforeEach(() => {
    for (const address of [WRITER, OTHER]) {
      const left = peekSentClaim(address, NOW, memory())
      if (left) clearSentClaim(left.hash, memory())
    }
  })

  it('holds the kind, the address, the hash and the time bound: no amount, no key', () => {
    const storage = memory()
    noteSentClaim(
      { address: WRITER, hash: 'h1', maxTime: MAX_TIME, amount: '5' } as never,
      storage
    )
    const raw = JSON.parse(storage.map.get(SENT_CLAIM_KEY)!)
    expect(Object.keys(raw).sort()).toEqual([
      'address',
      'hash',
      'kind',
      'maxTime',
    ])
    expect(raw.kind).toBe('claim')
  })

  it('uses its own key, apart from the balance withdrawal note', () => {
    expect(SENT_CLAIM_KEY).toBe('quilltip-earnings-claim-sent')
    const storage = memory()
    storage.setItem(
      'quilltip-balance-withdraw-sent',
      JSON.stringify({ address: WRITER, hash: 'other', maxTime: MAX_TIME })
    )
    expect(peekSentClaim(WRITER, NOW, storage)).toBeNull()
  })

  it('lives beside the balance withdrawal note: neither flow reads or clears the other', () => {
    // One person, one address, both requests in flight in one tab, even
    // under the same hash: each flow sees and ends only its own.
    const storage = memory()
    noteSentClaim({ address: WRITER, hash: 'same', maxTime: MAX_TIME }, storage)
    for (const kind of ['withdraw', 'start'] as const)
      expect(peekSentWithdrawal(WRITER, NOW, storage, kind)).toBeNull()
    noteSentWithdrawal(
      { address: WRITER, hash: 'same', maxTime: MAX_TIME, nothingSent: false },
      storage
    )
    expect([...storage.map.keys()].sort()).toEqual(
      [SENT_CLAIM_KEY, SENT_WITHDRAWAL_KEY].sort()
    )
    expect(peekSentClaim(WRITER, NOW, storage)?.kind).toBe('claim')
    expect(sentWithdrawal(WRITER, NOW, storage)?.kind).toBe('withdraw')

    clearSentWithdrawal('same', storage)
    expect(storage.map.has(SENT_WITHDRAWAL_KEY)).toBe(false)
    // In storage itself, not only through a reader's in-page copy.
    expect(storage.map.has(SENT_CLAIM_KEY)).toBe(true)
    expect(sentClaim(WRITER, NOW, storage)?.hash).toBe('same')

    noteSentWithdrawal(
      {
        kind: 'start',
        address: WRITER,
        hash: 'same',
        maxTime: MAX_TIME,
        nothingSent: true,
      },
      storage
    )
    clearSentClaim('same', storage)
    expect(storage.map.has(SENT_CLAIM_KEY)).toBe(false)
    expect(storage.map.has(SENT_WITHDRAWAL_KEY)).toBe(true)
    expect(peekSentWithdrawal(WRITER, NOW, storage, 'start')?.hash).toBe('same')
    clearSentWithdrawal('same', storage)
  })

  it('is read for its own address only', () => {
    const storage = memory()
    noteSentClaim({ address: WRITER, hash: 'h1', maxTime: MAX_TIME }, storage)
    expect(peekSentClaim(WRITER, NOW, storage)?.hash).toBe('h1')
    expect(peekSentClaim(OTHER, NOW, storage)).toBeNull()
    expect(peekSentClaim(null, NOW, storage)).toBeNull()
  })

  it('ignores a note of another kind', () => {
    const storage = memory()
    storage.setItem(
      SENT_CLAIM_KEY,
      JSON.stringify({
        kind: 'withdraw',
        address: WRITER,
        hash: 'h',
        maxTime: MAX_TIME,
      })
    )
    expect(peekSentClaim(WRITER, NOW, storage)).toBeNull()
  })

  it('lapses a minute past its time bound; peek reads, sentClaim forgets', () => {
    const storage = memory()
    noteSentClaim({ address: WRITER, hash: 'h1', maxTime: MAX_TIME }, storage)
    const late = MAX_TIME * 1000 + 60_001
    expect(peekSentClaim(WRITER, MAX_TIME * 1000 + 60_000, storage)).not.toBe(
      null
    )
    expect(peekSentClaim(WRITER, late, storage)).toBeNull()
    expect(storage.map.has(SENT_CLAIM_KEY)).toBe(true)
    expect(sentClaim(WRITER, late, storage)).toBeNull()
    expect(storage.map.has(SENT_CLAIM_KEY)).toBe(false)
  })

  it('lapses by the ledger’s clock, however far off this device’s is', () => {
    for (const ledgerOffset of [-180_000, 120_000]) {
      const storage = memory()
      noteSentClaim(
        { address: WRITER, hash: 'h1', maxTime: MAX_TIME, ledgerOffset },
        storage
      )
      const ends = MAX_TIME * 1000 + 60_000 - ledgerOffset
      expect(peekSentClaim(WRITER, ends, storage)?.hash).toBe('h1')
      expect(sentClaim(WRITER, ends + 1, storage)).toBeNull()
    }
  })

  it('clears only its own hash', () => {
    const storage = memory()
    noteSentClaim({ address: WRITER, hash: 'h1', maxTime: MAX_TIME }, storage)
    clearSentClaim('h2', storage)
    expect(storage.map.has(SENT_CLAIM_KEY)).toBe(true)
    clearSentClaim('h1', storage)
    expect(storage.map.has(SENT_CLAIM_KEY)).toBe(false)
  })
})

describe('a noted send', () => {
  it('writes the note before the request leaves', async () => {
    const storage = memory()
    let seen: string | null = null
    const hash = await sendNotedClaim({
      address: WRITER,
      preparedHash: 'h1',
      maxTime: MAX_TIME,
      storage,
      submit: async () => {
        seen = storage.map.get(SENT_CLAIM_KEY) ?? null
        return 'h1'
      },
    })
    expect(hash).toBe('h1')
    expect(JSON.parse(seen!).hash).toBe('h1')
    // Kept until the claim ends: the flow clears it on its answer.
    expect(storage.map.has(SENT_CLAIM_KEY)).toBe(true)
  })

  it('clears the note when the send is refused before the network took it', async () => {
    const storage = memory()
    await expect(
      sendNotedClaim({
        address: WRITER,
        preparedHash: 'h1',
        maxTime: MAX_TIME,
        storage,
        submit: async () => {
          throw new StepError({ kind: 'failed' })
        },
      })
    ).rejects.toBeInstanceOf(StepError)
    expect(storage.map.has(SENT_CLAIM_KEY)).toBe(false)
  })

  it('follows the hash the network reports when it differs', async () => {
    const storage = memory()
    await sendNotedClaim({
      address: WRITER,
      preparedHash: 'h1',
      maxTime: MAX_TIME,
      storage,
      submit: async () => 'h2',
    })
    expect(JSON.parse(storage.map.get(SENT_CLAIM_KEY)!).hash).toBe('h2')
  })
})

describe('the check after the wallet signs', () => {
  const signed = { requestId: 'claim-1', kind: 'tx', signedXdr: 'x' }
  const steps = (allowed: () => boolean, current = () => true) => {
    const drop = vi.fn()
    const approve = vi.fn(async () => signed)
    return {
      drop,
      approve,
      run: () => approveWhileOff({ approve, drop, allowed, current }),
    }
  }

  it('hands on the signed claim while Quilltip withdrawal is still off', async () => {
    const { run, drop } = steps(() => true)
    await expect(run()).resolves.toBe(signed)
    expect(drop).not.toHaveBeenCalled()
  })

  it('drops a claim signed while Quilltip withdrawal came on, and refuses with plain words', async () => {
    // Off when the wallet opened, on by the time it signed.
    let on = false
    const { run, drop, approve } = steps(() => !on)
    approve.mockImplementation(async () => {
      on = true
      return signed
    })
    const refusal = await run().catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(StepError)
    expect((refusal as StepError).failure).toEqual({
      kind: 'refused',
      message: SERVER_WITHDRAWAL_ON,
      retry: false,
    })
    expect(drop).toHaveBeenCalledWith(signed)
  })

  it('drops a claim no longer current, with no words of its own', async () => {
    const { run, drop } = steps(
      () => true,
      () => false
    )
    await expect(run()).resolves.toBeNull()
    expect(drop).toHaveBeenCalledWith(signed)
  })

  it('passes a wallet refusal on untouched, with nothing to drop', async () => {
    const { run, drop, approve } = steps(() => true)
    approve.mockRejectedValue(new StepError({ kind: 'cancelled' }))
    await expect(run()).rejects.toBeInstanceOf(StepError)
    expect(drop).not.toHaveBeenCalled()
  })
})

describe('time bounds', () => {
  afterEach(() => vi.useRealTimers())

  it('within answers the fallback when a read hangs or fails', async () => {
    vi.useFakeTimers()
    const hung = within(new Promise<string>(() => {}), 5_000, 'none')
    vi.advanceTimersByTime(5_000)
    await expect(hung).resolves.toBe('none')
    await expect(
      within(Promise.reject(new Error('x')), 5, 'none')
    ).resolves.toBe('none')
    await expect(within(Promise.resolve('7'), 5, 'none')).resolves.toBe('7')
  })

  it('bounded refuses with plain words when the prepare hangs', async () => {
    vi.useFakeTimers()
    const hung = bounded(new Promise(() => {}), 30_000)
    vi.advanceTimersByTime(30_000)
    await expect(hung).rejects.toMatchObject({
      failure: { kind: 'refused', message: NO_ANSWER },
    })
  })
})

describe('the words of a stopped claim', () => {
  it('says what Stellar testnet shows of the earnings after a refused or timed out send', () => {
    const left = BigInt(39_000_000)
    expect(claimOutcomeView('failed', left)).toEqual({
      body: 'This did not go through. Stellar testnet shows 3.9 XLM ready for you to withdraw. You can try again.',
      action: 'try-again',
    })
    expect(claimOutcomeView('expired', left)).toEqual({
      body: 'This timed out. Stellar testnet shows 3.9 XLM ready for you to withdraw. You can try again.',
      action: 'try-again',
    })
    // Nothing left is a payment to this same wallet, by another request.
    // The writer can have moved the money since.
    expect(claimOutcomeView('failed', BigInt(0))).toEqual({
      body: 'These earnings were already paid to your wallet. Stellar testnet shows nothing left to withdraw. This new request sent no money.',
      action: 'none',
    })
    expect(claimOutcomeView('expired', BigInt(0))).toEqual({
      body: 'These earnings were already paid to your wallet. Stellar testnet shows nothing left to withdraw.',
      action: 'none',
    })
    expect(CANCELLED_AND_PAID).toEqual({
      body: 'This request was cancelled, so it was not sent. These earnings were already paid to your wallet. Stellar testnet shows nothing left to withdraw.',
      action: 'none',
    })
    expect(STILL_CHECKING_EARNINGS).toBe(
      'Still checking your earnings on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether they were paid. You can wait, or close this. If they were paid, the money went to your wallet.'
    )
  })

  it('names another account and the wrong network with a way on', () => {
    const wrong = claimFailureView({
      kind: 'wrong-account',
      expected: WRITER,
      actual: OTHER,
    })!
    expect(wrong.body.length).toBeGreaterThan(0)
    const network = claimFailureView({
      kind: 'wrong-network',
      when: 'after',
      network: null,
    })!
    expect(network.body).toMatch(/testnet/i)
  })

  it('leaves a decline to the review, with no failure view', () => {
    expect(claimFailureView({ kind: 'cancelled' })).toBeNull()
  })
})
