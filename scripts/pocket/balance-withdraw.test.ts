/**
 * A reader's withdrawal of a closing balance after its unlock
 * (lib/pocket/balanceWithdraw.ts): the wallet step is offered only when the
 * balance is closing and unlocked by the same rule the balance says
 * "Unlocked" with, never a ledger early; the amount is what `Tab.withdraw`
 * pays (practice money stays); every refusal and failure is in the
 * reader's words and says nothing moved; a withdrawal this page sent is
 * followed from the tab's session storage, never sent again; and an open
 * balance tells a cancelling deposit from a paid withdrawal by the
 * server's own figures. And the reading carries the unlock only while
 * closing.
 */
import { describe, expect, it } from 'vitest'
import {
  NOT_UNLOCKED,
  NOT_WAITING_ANY_MORE,
  NO_WITHDRAWAL,
  SENT_WITHDRAWAL_KEY,
  WITHDRAW_PAUSED,
  WITHDRAW_REFUSAL_CODES,
  balanceWithdrawState,
  clearSentWithdrawal,
  noteSentWithdrawal,
  peekSentWithdrawal,
  sendNotedWithdrawal,
  sentWithdrawal,
  withdrawAmount,
  withdrawFailureView,
  withdrawOutcomeView,
  withdrawRefusalWords,
} from '../../lib/pocket/balanceWithdraw'
import { LEDGER_SECONDS } from '../../lib/payments/format'
import {
  readingFromSession,
  type SessionShape,
} from '../../lib/addMoney/operation'
import type { Reading } from '../../lib/addMoney/services'

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0)
const UNLOCK = 1_000_000
const XLM = 10_000_000
const DAY_LEDGERS = 86_400 / LEDGER_SECONDS
const ADDRESS = 'GREADER'

function reading(over: Partial<Reading> = {}): Reading {
  return {
    userId: 'reader',
    address: ADDRESS,
    status: 'closing',
    confirmed: String(20 * XLM),
    available: String(20 * XLM),
    priceUsd: 0.127328,
    priceAt: NOW,
    accepting: true,
    keys: [],
    device: 'none',
    deviceKeyId: null,
    ledger: { sequence: UNLOCK, closedAt: NOW },
    withdrawUnlockLedger: UNLOCK,
    gift: '0',
    ...over,
  }
}

describe('when the wallet step is offered', () => {
  it('waits for the reading', () => {
    expect(balanceWithdrawState(undefined, NOW)).toEqual({ kind: 'loading' })
  })

  it('needs a signed-in reader with a linked wallet', () => {
    expect(balanceWithdrawState(reading({ userId: null }), NOW)).toEqual({
      kind: 'signed-out',
    })
    expect(balanceWithdrawState(reading({ address: null }), NOW)).toEqual({
      kind: 'no-wallet',
    })
  })

  it('offers nothing with no withdrawal waiting', () => {
    expect(balanceWithdrawState(reading({ status: 'none' }), NOW)).toEqual({
      kind: 'not-closing',
      status: 'none',
    })
  })

  it('tells a deposit that cancelled it from a paid withdrawal by the server’s figures', () => {
    const open = (over: Partial<Reading>) =>
      balanceWithdrawState(
        reading({ status: 'open', withdrawUnlockLedger: undefined, ...over }),
        NOW
      )
    // A deposit adds money of the reader's own on top of the practice money.
    expect(
      open({ confirmed: String(23 * XLM), gift: String(3 * XLM) })
    ).toEqual({ kind: 'not-closing', status: 'open', left: 'own-money' })
    expect(open({ confirmed: String(20 * XLM), gift: '0' })).toEqual({
      kind: 'not-closing',
      status: 'open',
      left: 'own-money',
    })
    // A paid withdrawal leaves exactly the practice money.
    expect(open({ confirmed: String(3 * XLM), gift: String(3 * XLM) })).toEqual(
      { kind: 'not-closing', status: 'open', left: 'practice-only' }
    )
    // An answer without the gift cannot tell.
    expect(open({ confirmed: String(3 * XLM), gift: undefined })).toEqual({
      kind: 'not-closing',
      status: 'open',
      left: 'unknown',
    })
    // Nothing at all left, practice or own: never "practice money stays".
    for (const gift of ['0', undefined, String(3 * XLM)])
      expect(open({ confirmed: '0', available: '0', gift })).toEqual({
        kind: 'not-closing',
        status: 'open',
        left: 'empty',
      })
  })

  it('ends the withdrawal, sending nothing, when nothing at all is left', () => {
    // The contract accepts a withdraw of nothing and ends the withdrawal:
    // the one way out for a reader who cannot add money.
    expect(
      balanceWithdrawState(reading({ confirmed: '0', available: '0' }), NOW)
    ).toEqual({ kind: 'ready', amount: '0', stays: '0' })
    // Still locked first: the day is said before anything else.
    expect(
      balanceWithdrawState(
        reading({
          confirmed: '0',
          available: '0',
          ledger: { sequence: UNLOCK - 1, closedAt: NOW },
        }),
        NOW
      ).kind
    ).toBe('locked')
  })

  it('is ready at the unlock ledger itself, never one ledger before', () => {
    const at = (sequence: number) =>
      balanceWithdrawState(
        reading({ ledger: { sequence, closedAt: NOW } }),
        NOW
      ).kind
    expect(at(UNLOCK)).toBe('ready')
    expect(at(UNLOCK + 100)).toBe('ready')
    expect(at(UNLOCK - 1)).toBe('locked')
    expect(at(UNLOCK - 2 * DAY_LEDGERS)).toBe('locked')
  })

  it('is locked, never ready, with no unlock ledger or no ledger read', () => {
    expect(
      balanceWithdrawState(reading({ withdrawUnlockLedger: null }), NOW).kind
    ).toBe('locked')
    expect(
      balanceWithdrawState(reading({ withdrawUnlockLedger: undefined }), NOW)
        .kind
    ).toBe('locked')
    expect(balanceWithdrawState(reading({ ledger: null }), NOW).kind).toBe(
      'locked'
    )
  })

  it('says the day or soon while locked, as the balance does', () => {
    const ahead = balanceWithdrawState(
      reading({
        ledger: { sequence: UNLOCK - 2 * DAY_LEDGERS, closedAt: NOW },
      }),
      NOW
    )
    expect(ahead.kind === 'locked' && ahead.unlock).toMatchObject({
      ready: false,
      overdue: false,
    })
    const late = balanceWithdrawState(
      reading({
        ledger: { sequence: UNLOCK - 100, closedAt: NOW - 2 * 86_400_000 },
      }),
      NOW
    )
    expect(late.kind === 'locked' && late.unlock).toMatchObject({
      ready: false,
      overdue: true,
    })
  })
})

describe('the amount', () => {
  it('is the whole balance with no practice money', () => {
    expect(balanceWithdrawState(reading(), NOW)).toEqual({
      kind: 'ready',
      amount: String(20 * XLM),
      stays: '0',
    })
  })

  it('leaves unspent practice money in the balance, as the contract does', () => {
    expect(withdrawAmount(reading({ gift: String(3 * XLM) }))).toEqual({
      amount: String(17 * XLM),
      stays: String(3 * XLM),
    })
    // Never below zero.
    expect(
      withdrawAmount(
        reading({ confirmed: String(2 * XLM), gift: String(3 * XLM) })
      )
    ).toEqual({ amount: '0', stays: String(2 * XLM) })
  })

  it('is nothing with only practice money left: the withdraw only ends the withdrawal', () => {
    expect(
      balanceWithdrawState(
        reading({
          confirmed: String(3 * XLM),
          available: String(3 * XLM),
          gift: String(3 * XLM),
        }),
        NOW
      )
    ).toEqual({ kind: 'ready', amount: '0', stays: String(3 * XLM) })
  })
})

describe('refusals and failures in the reader’s words', () => {
  it('gives every known code its own words, and never the server’s', () => {
    for (const code of WITHDRAW_REFUSAL_CODES) {
      const words = withdrawRefusalWords(code)
      expect(words, code).not.toMatch(/\b(tab|ledger|contract|v2)\b/i)
      expect(words, code).not.toMatch(/adding money is not available/i)
    }
    expect(withdrawRefusalWords('TAB_NO_WITHDRAWAL')).toBe(NO_WITHDRAWAL)
    expect(withdrawRefusalWords('CHAIN_V2_DISABLED')).toBe(WITHDRAW_PAUSED)
    expect(withdrawRefusalWords('SOMETHING_NEW')).toBe(
      'Quilltip could not prepare the withdrawal.'
    )
  })

  it('treats a declined wallet as the reader’s choice', () => {
    expect(withdrawFailureView({ kind: 'cancelled' })).toBeNull()
  })

  it('says of a refused request only that it sent no money: another tab can have finished the withdrawal', () => {
    expect(withdrawFailureView({ kind: 'failed' })).toEqual({
      body: 'This did not go through. This new request sent no money.',
      action: 'try-again',
    })
    expect(withdrawFailureView({ kind: 'expired' })?.body).toMatch(
      /^This timed out\. .*can take a while\. Check before you try again\.$/
    )
  })

  it('says that nothing was withdrawn only when Stellar testnet shows the withdrawal still waiting', () => {
    for (const [end, start] of [
      ['failed', 'This did not go through.'],
      ['expired', 'This timed out.'],
    ] as const) {
      expect(withdrawOutcomeView(end, true), end).toEqual({
        body: `${start} Stellar testnet shows the withdrawal still waiting, so nothing has been withdrawn yet. You can try again.`,
        action: 'try-again',
      })
      expect(withdrawOutcomeView(end, false).body, end).not.toMatch(
        /nothing (has been|was) withdrawn/i
      )
    }
  })

  it('once none waits, only a refused request is sure to have sent no money', () => {
    expect(withdrawOutcomeView('failed', false)).toEqual({
      body: `${NOT_WAITING_ANY_MORE} This new request sent no money.`,
      action: 'none',
    })
    // A request that timed out here can be the one that paid.
    expect(withdrawOutcomeView('expired', false)).toEqual({
      body: NOT_WAITING_ANY_MORE,
      action: 'none',
    })
  })

  it('names the linked wallet when another account is connected', () => {
    const view = withdrawFailureView({
      kind: 'wrong-account',
      expected: 'GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSWXYZ',
      actual: 'GDEFDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSSTUV',
    })
    expect(view?.action).toBe('connect-again')
    expect(view?.body).toMatch(/Nothing was signed\.$/)
  })

  it('says nothing was sent when another account signed', () => {
    const view = withdrawFailureView({
      kind: 'wrong-account',
      expected: 'GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSWXYZ',
      actual: null,
    })
    expect(view?.action).toBe('connect-again')
    expect(view?.body).toMatch(/^Your wallet signed with another account\./)
    expect(view?.body).toMatch(/Nothing was sent\.$/)
    expect(view?.body).not.toMatch(/Nothing was signed/)
  })

  it('says where the money is when no withdrawal is waiting any more, and only of the new request that it sent none', () => {
    expect(
      withdrawFailureView({
        kind: 'refused',
        message: NOT_WAITING_ANY_MORE,
        retry: false,
        otherRequest: true,
      })
    ).toEqual({
      body: 'No withdrawal is waiting on Stellar testnet any more. If you withdrew it, the money is in your wallet. If you added money, that cancelled it. Your balance here can take a while to show it. This new request sent no money.',
      action: 'none',
    })
  })

  it('asks for testnet when the wallet is on another network', () => {
    const view = withdrawFailureView({
      kind: 'wrong-network',
      when: 'before',
      network: 'Mainnet',
    })
    expect(view?.action).toBe('check-again')
    expect(view?.body).toMatch(/Switch your wallet to Testnet\./)
  })

  it('offers Try again for a refusal that can change, and none for one that cannot', () => {
    expect(
      withdrawFailureView({ kind: 'refused', message: NOT_UNLOCKED })
    ).toEqual({
      body: `${NOT_UNLOCKED} No money was sent.`,
      action: 'try-again',
    })
    expect(
      withdrawFailureView({ kind: 'refused', message: 'x', retry: false })
        ?.action
    ).toBe('none')
  })
})

describe('a withdrawal this tab sent', () => {
  /** A session store as the browser keeps it, one per tab. */
  function memoryStorage() {
    const items = new Map<string, string>()
    return {
      items,
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
      removeItem: (k: string) => void items.delete(k),
    }
  }
  const maxTime = Math.floor(NOW / 1000) + 300

  it('is followed for the same reader until its time bound passes', () => {
    const storage = memoryStorage()
    noteSentWithdrawal(
      { address: ADDRESS, hash: 'h1', maxTime, nothingSent: false },
      storage
    )
    expect(sentWithdrawal(ADDRESS, NOW, storage)?.hash).toBe('h1')
    expect(sentWithdrawal('GOTHER', NOW, storage)).toBeNull()
    expect(sentWithdrawal(null, NOW, storage)).toBeNull()
    // A minute past its bound it can no longer land.
    expect(sentWithdrawal(ADDRESS, maxTime * 1000 + 61_000, storage)).toBeNull()
    expect(sentWithdrawal(ADDRESS, NOW, storage)).toBeNull()
    expect(storage.items.size).toBe(0)
  })

  it('is kept in the tab’s session storage: the kind, the address, the hash, the time bound and whether it sends nothing, only', () => {
    const storage = memoryStorage()
    noteSentWithdrawal(
      {
        address: ADDRESS,
        hash: 'h3',
        maxTime,
        nothingSent: true,
        amount: '5',
      } as never,
      storage
    )
    expect([...storage.items.keys()]).toEqual([SENT_WITHDRAWAL_KEY])
    expect(SENT_WITHDRAWAL_KEY).toBe('quilltip-balance-withdraw-sent')
    expect(JSON.parse(storage.items.get(SENT_WITHDRAWAL_KEY)!)).toEqual({
      kind: 'withdraw',
      address: ADDRESS,
      hash: 'h3',
      maxTime,
      nothingSent: true,
    })
    // What a reload reads back, the flag with it.
    storage.items.set(
      SENT_WITHDRAWAL_KEY,
      JSON.stringify({
        address: ADDRESS,
        hash: 'h4',
        maxTime,
        nothingSent: true,
      })
    )
    // A note from before notes had a kind follows a withdrawal.
    expect(sentWithdrawal(ADDRESS, NOW, storage)).toEqual({
      kind: 'withdraw',
      address: ADDRESS,
      hash: 'h4',
      maxTime,
      nothingSent: true,
    })
    // A note without the flag, or with anything but true, sends money.
    for (const nothingSent of [undefined, 'true', 1]) {
      storage.items.set(
        SENT_WITHDRAWAL_KEY,
        JSON.stringify({ address: ADDRESS, hash: 'h4', maxTime, nothingSent })
      )
      expect(sentWithdrawal(ADDRESS, NOW, storage)?.nothingSent).toBe(false)
    }
    // Something unreadable there: the page's own note answers.
    storage.items.set(SENT_WITHDRAWAL_KEY, '{')
    expect(sentWithdrawal(ADDRESS, NOW, storage)?.hash).toBe('h3')
    clearSentWithdrawal('h3', storage)
    expect(storage.items.size).toBe(0)
    expect(sentWithdrawal(ADDRESS, NOW, storage)).toBeNull()
  })

  it('is forgotten by its own hash only', () => {
    const storage = memoryStorage()
    noteSentWithdrawal(
      { address: ADDRESS, hash: 'h2', maxTime, nothingSent: false },
      storage
    )
    clearSentWithdrawal('other', storage)
    expect(sentWithdrawal(ADDRESS, NOW, storage)?.hash).toBe('h2')
    clearSentWithdrawal('h2', storage)
    expect(sentWithdrawal(ADDRESS, NOW, storage)).toBeNull()
    expect(storage.items.size).toBe(0)
  })

  it('still holds in the page when storage is blocked', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
    }
    noteSentWithdrawal(
      { address: ADDRESS, hash: 'h5', maxTime, nothingSent: false },
      blocked
    )
    expect(sentWithdrawal(ADDRESS, NOW, blocked)?.hash).toBe('h5')
    clearSentWithdrawal('h5', blocked)
    expect(sentWithdrawal(ADDRESS, NOW, blocked)).toBeNull()
  })

  it('ends by the ledger’s clock, however far off this device’s is', () => {
    for (const ledgerOffset of [-180_000, 120_000]) {
      const storage = memoryStorage()
      noteSentWithdrawal(
        {
          address: ADDRESS,
          hash: 'h7',
          maxTime,
          ledgerOffset,
          nothingSent: false,
        },
        storage
      )
      const ends = maxTime * 1000 + 60_000 - ledgerOffset
      expect(peekSentWithdrawal(ADDRESS, ends, storage)?.hash).toBe('h7')
      expect(sentWithdrawal(ADDRESS, ends + 1, storage)).toBeNull()
    }
  })

  it('is read without being written when peeked, as during a render', () => {
    const storage = memoryStorage()
    noteSentWithdrawal(
      { address: ADDRESS, hash: 'h6', maxTime, nothingSent: false },
      storage
    )
    const late = maxTime * 1000 + 61_000
    const writes: string[] = []
    const watched = {
      getItem: storage.getItem,
      setItem: (k: string, v: string) => {
        writes.push(`set ${k}`)
        storage.setItem(k, v)
      },
      removeItem: (k: string) => {
        writes.push(`remove ${k}`)
        storage.removeItem(k)
      },
    }
    expect(peekSentWithdrawal(ADDRESS, NOW, watched)?.hash).toBe('h6')
    expect(peekSentWithdrawal(ADDRESS, late, watched)).toBeNull()
    expect(writes).toEqual([])
    expect(storage.items.size).toBe(1)
    // Only `sentWithdrawal` forgets the expired note.
    expect(sentWithdrawal(ADDRESS, late, watched)).toBeNull()
    expect(writes).toEqual([`remove ${SENT_WITHDRAWAL_KEY}`])
  })
})

describe('sending a withdrawal', () => {
  function memoryStorage() {
    const items = new Map<string, string>()
    return {
      items,
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
      removeItem: (k: string) => void items.delete(k),
    }
  }
  const maxTime = Math.floor(NOW / 1000) + 300
  const send = (
    storage: ReturnType<typeof memoryStorage>,
    submit: () => Promise<string>,
    preparedHash: string | null = 'tx-1',
    nothingSent = false
  ) =>
    sendNotedWithdrawal({
      address: ADDRESS,
      preparedHash,
      maxTime,
      nothingSent,
      submit,
      storage,
    })

  it('notes whether it sends nothing, before it is sent and after, for a reload to read', async () => {
    for (const nothingSent of [true, false]) {
      const storage = memoryStorage()
      let whileSending: boolean | null = null
      await send(
        storage,
        async () => {
          whileSending = JSON.parse(
            storage.items.get(SENT_WITHDRAWAL_KEY)!
          ).nothingSent
          return 'tx-1'
        },
        'tx-1',
        nothingSent
      )
      expect(whileSending).toBe(nothingSent)
      expect(
        JSON.parse(storage.items.get(SENT_WITHDRAWAL_KEY)!).nothingSent
      ).toBe(nothingSent)
      expect(sentWithdrawal(ADDRESS, NOW, storage)?.nothingSent).toBe(
        nothingSent
      )
      // A different hash from the network keeps the flag.
      clearSentWithdrawal('tx-1', storage)
      await send(storage, async () => 'tx-other', 'tx-1', nothingSent)
      expect(sentWithdrawal(ADDRESS, NOW, storage)?.nothingSent).toBe(
        nothingSent
      )
      clearSentWithdrawal('tx-other', storage)
    }
  })

  it('notes the withdrawal before it is sent', async () => {
    const storage = memoryStorage()
    let seenWhileSending: string | null = null
    const hash = await send(storage, async () => {
      // A reload at this moment reads the note.
      seenWhileSending = sentWithdrawal(ADDRESS, NOW, storage)?.hash ?? null
      return 'tx-1'
    })
    expect(seenWhileSending).toBe('tx-1')
    expect(hash).toBe('tx-1')
    expect(sentWithdrawal(ADDRESS, NOW, storage)?.hash).toBe('tx-1')
  })

  it('clears the note when the send throws, and passes the error on', async () => {
    const storage = memoryStorage()
    const refused = new Error('refused before the network took it')
    await expect(
      send(storage, async () => {
        throw refused
      })
    ).rejects.toBe(refused)
    expect(storage.items.size).toBe(0)
    expect(sentWithdrawal(ADDRESS, NOW, storage)).toBeNull()
  })

  it('follows the hash the network returned when it differs, or when none was prepared', async () => {
    const storage = memoryStorage()
    await send(storage, async () => 'tx-other')
    expect(sentWithdrawal(ADDRESS, NOW, storage)?.hash).toBe('tx-other')
    // Settled: the page's own copy of the note goes too.
    clearSentWithdrawal('tx-other', storage)
    const later = memoryStorage()
    let seen: unknown = 'unset'
    await send(
      later,
      async () => {
        seen = sentWithdrawal(ADDRESS, NOW, later)
        return 'tx-2'
      },
      null
    )
    expect(seen).toBeNull()
    expect(sentWithdrawal(ADDRESS, NOW, later)?.hash).toBe('tx-2')
  })
})

describe('the reading', () => {
  const session = (over: Partial<SessionShape>): SessionShape => ({
    userId: 'reader',
    status: 'open',
    tokens: [
      {
        confirmed: String(20 * XLM),
        available: String(20 * XLM),
        gift: String(XLM),
      },
    ],
    prices: [{ token: 'xlm', usd: 0.127328, at: NOW }],
    priceMaxAgeMs: 600_000,
    settlement: { enabled: true },
    ledger: { sequence: UNLOCK, closedAt: NOW },
    ...over,
  })
  const input = { address: ADDRESS, keys: [], device: null, deviceKeyId: null }

  it('carries the unlock and the practice money while closing', () => {
    const r = readingFromSession(
      session({ status: 'closing', withdrawUnlockLedger: UNLOCK }),
      input,
      NOW
    )
    expect(r).toMatchObject({ withdrawUnlockLedger: UNLOCK, gift: String(XLM) })
    // An older deployment's answer: no unlock, so never ready.
    const older = readingFromSession(session({ status: 'closing' }), input, NOW)
    expect(older.withdrawUnlockLedger).toBeNull()
    expect(balanceWithdrawState(older, NOW).kind).toBe('locked')
    // An older answer without the gift: not known, never taken as none. The
    // withdrawal is offered all the same.
    const silent = readingFromSession(
      session({
        status: 'closing',
        withdrawUnlockLedger: UNLOCK,
        tokens: [{ confirmed: String(20 * XLM), available: String(20 * XLM) }],
      }),
      input,
      NOW
    )
    expect('gift' in silent).toBe(false)
    expect(balanceWithdrawState(silent, NOW)).toEqual({
      kind: 'ready',
      amount: String(20 * XLM),
      stays: '0',
    })
  })

  it('carries the practice money of an open balance, and no unlock', () => {
    const r = readingFromSession(session({}), input, NOW)
    expect('withdrawUnlockLedger' in r).toBe(false)
    expect(r.gift).toBe(String(XLM))
    // An older answer without the gift: not known, never taken as none.
    const older = readingFromSession(
      session({
        tokens: [{ confirmed: String(20 * XLM), available: String(20 * XLM) }],
      }),
      input,
      NOW
    )
    expect('gift' in older).toBe(false)
  })

  it('leaves a reading with no balance as it was', () => {
    const r = readingFromSession(
      session({ status: 'none', tokens: [] }),
      input,
      NOW
    )
    expect('withdrawUnlockLedger' in r).toBe(false)
    expect('gift' in r).toBe(false)
  })
})
