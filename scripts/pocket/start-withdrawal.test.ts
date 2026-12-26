/**
 * A reader starts the withdrawal of an open balance
 * (lib/pocket/startWithdrawal.ts): a start is offered only where the
 * contract allows it (money of the reader's own above the practice money,
 * no withdrawal under way), and the server's own balance refuses the rest
 * before the wallet is asked, in the reader's words; a start this tab sent
 * is noted with its kind, so the withdrawal after the unlock never follows
 * it, nor it the withdrawal; and a read after the network's confirmation
 * never holds the step that waits on it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALREADY_STARTED,
  CANCELLED_AND_STARTED,
  NOTHING_OF_YOUR_OWN,
  NOTHING_TO_WITHDRAW,
  STILL_CHECKING_START,
  UNLOCK_DAYS,
  alreadyStartedWords,
  startFailureView,
  startOutcomeView,
  startRefusal,
  startRefusalWords,
  startWithdrawalState,
} from '../../lib/pocket/startWithdrawal'
import {
  SENT_WITHDRAWAL_KEY,
  WITHDRAW_PAUSED,
  CONFIRMED_START_MS,
  clearSentWithdrawal,
  confirmSentStart,
  markSentStartShown,
  noteSentWithdrawal,
  onSentWithdrawalChange,
  peekSentStart,
  sentWithdrawalEnds,
  peekSentWithdrawal,
  sendNotedWithdrawal,
  sentWithdrawal,
} from '../../lib/pocket/balanceWithdraw'
import { within } from '../../lib/pocket/askNetwork'
import type { Reading } from '../../lib/addMoney/services'

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0)
const XLM = 10_000_000
const ADDRESS = 'GREADER'

function reading(over: Partial<Reading> = {}): Reading {
  return {
    userId: 'reader',
    address: ADDRESS,
    status: 'open',
    confirmed: String(20 * XLM),
    available: String(20 * XLM),
    priceUsd: 0.127328,
    priceAt: NOW,
    accepting: true,
    keys: [],
    device: 'none',
    deviceKeyId: null,
    ledger: { sequence: 1_000_000, closedAt: NOW },
    gift: '0',
    ...over,
  }
}

describe('when a start is offered', () => {
  it('waits for the reading, and needs a signed-in wallet account', () => {
    expect(startWithdrawalState(undefined)).toEqual({ kind: 'loading' })
    expect(startWithdrawalState(reading({ userId: null }))).toEqual({
      kind: 'signed-out',
    })
    // A passkey account has no wallet linked: nothing can sign the start.
    expect(startWithdrawalState(reading({ address: null }))).toEqual({
      kind: 'no-wallet',
    })
  })

  it('offers it for the reader’s own money, with the practice money that stays and the tips still owed', () => {
    expect(startWithdrawalState(reading())).toEqual({
      kind: 'ready',
      own: String(20 * XLM),
      practice: '0',
      owed: '0',
    })
    // Own and practice money: only the own money is withdrawn later.
    expect(
      startWithdrawalState(
        reading({
          confirmed: String(23 * XLM),
          available: String(23 * XLM),
          gift: String(3 * XLM),
        })
      )
    ).toEqual({
      kind: 'ready',
      own: String(20 * XLM),
      practice: String(3 * XLM),
      owed: '0',
    })
    // Tips accepted and not yet paid still come out of it meanwhile.
    expect(
      startWithdrawalState(reading({ available: String(18 * XLM) }))
    ).toMatchObject({ kind: 'ready', owed: String(2 * XLM) })
    // An answer without the gift counts none: the contract is the check.
    expect(startWithdrawalState(reading({ gift: undefined }))).toMatchObject({
      kind: 'ready',
      own: String(20 * XLM),
    })
  })

  it('never offers it where the contract refuses a start', () => {
    // Practice money alone: `NothingToWithdraw`.
    for (const gift of [String(3 * XLM), String(5 * XLM)])
      expect(
        startWithdrawalState(reading({ confirmed: String(3 * XLM), gift }))
      ).toEqual({ kind: 'practice-only' })
    // Nothing at all, or no balance.
    expect(
      startWithdrawalState(reading({ confirmed: '0', available: '0' }))
    ).toEqual({ kind: 'no-balance' })
    expect(startWithdrawalState(reading({ status: 'none' }))).toEqual({
      kind: 'no-balance',
    })
    // A withdrawal under way: `WithdrawPending`.
    expect(
      startWithdrawalState(
        reading({ status: 'closing', withdrawUnlockLedger: 1_051_840 })
      )
    ).toEqual({ kind: 'started' })
  })

  it('waits the contract’s withdrawal delay, read from its source', () => {
    // contracts/tab/src/storage.rs: WITHDRAW_DELAY = <n> * DAY, with DAY
    // in contracts/shared/src/constants.rs. The review's days follow it.
    const constant = (file: string, name: string) => {
      const text = readFileSync(join(process.cwd(), file), 'utf8')
      const match = text.match(new RegExp(`pub const ${name}: u32 = ([^;]+);`))
      if (!match) throw new Error(`${name} not found in ${file}`)
      return (match[1] ?? '').replace(/_/g, '').trim()
    }
    const day = Number(constant('contracts/shared/src/constants.rs', 'DAY'))
    const delay = constant('contracts/tab/src/storage.rs', 'WITHDRAW_DELAY')
    const days = delay.match(/^(\d+) \* DAY$/)
    expect(day).toBeGreaterThan(0)
    expect(days, `WITHDRAW_DELAY = ${delay}`).not.toBeNull()
    expect(Number(days![1])).toBe(UNLOCK_DAYS)
    expect(UNLOCK_DAYS).toBe(3)
  })
})

describe('the server’s own balance, read again as the start is prepared', () => {
  const session = (
    status: 'none' | 'open' | 'closing',
    confirmed: string,
    gift?: string
  ) => ({ status, tokens: [{ confirmed, gift }] })

  it('allows a start only with money of the reader’s own and no withdrawal under way', () => {
    expect(startRefusal(session('open', String(20 * XLM), '0'))).toBeNull()
    expect(
      startRefusal(session('open', String(20 * XLM), String(3 * XLM)))
    ).toBeNull()
    expect(startRefusal(session('open', String(20 * XLM)))).toBeNull()
  })

  it('refuses before the wallet: already started, practice money alone, nothing, signed out', () => {
    // The reader may hold practice money too, which no withdrawal pays.
    expect(ALREADY_STARTED).toBe(
      'A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks.'
    )
    expect(startRefusal(session('closing', String(20 * XLM), '0'))).toBe(
      ALREADY_STARTED
    )
    expect(
      startRefusal(session('open', String(3 * XLM), String(3 * XLM)))
    ).toBe(NOTHING_OF_YOUR_OWN)
    expect(startRefusal(session('open', '0', '0'))).toBe(NOTHING_TO_WITHDRAW)
    expect(startRefusal(session('none', '0'))).toBe(NOTHING_TO_WITHDRAW)
    expect(startRefusal({ status: 'open', tokens: [] })).toBe(
      NOTHING_TO_WITHDRAW
    )
    expect(startRefusal(null)).toBe(NOTHING_TO_WITHDRAW)
  })

  it('names no money of the reader’s own where none is left in a balance being withdrawn', () => {
    // Tips sent before the start settled, and used the last of it.
    const practice = { confirmed: String(3 * XLM), gift: String(3 * XLM) }
    const empty = { confirmed: '0', gift: '0' }
    const own = { confirmed: String(3 * XLM + 1), gift: String(3 * XLM) }
    expect(alreadyStartedWords(practice)).toBe(
      'A withdrawal of your balance has already started. Nothing of your own is left to withdraw, only practice money.'
    )
    expect(alreadyStartedWords(practice, true)).toBe(
      'A withdrawal of your balance has already started, and it has unlocked. Nothing of your own is left to withdraw, only practice money.'
    )
    expect(alreadyStartedWords(empty)).toBe(
      'A withdrawal of your balance has already started. Nothing is left in your balance to withdraw.'
    )
    expect(alreadyStartedWords(empty, true)).toBe(
      'A withdrawal of your balance has already started, and it has unlocked. Nothing is left in your balance to withdraw.'
    )
    // One stroop above the practice money, and an answer without the gift.
    for (const balance of [own, { confirmed: String(3 * XLM) }]) {
      expect(alreadyStartedWords(balance)).toBe(ALREADY_STARTED)
      expect(alreadyStartedWords(balance, true)).toBe(
        'A withdrawal of your balance has already started, and it has unlocked. The money you added can now be withdrawn.'
      )
    }
    // The server's own balance, before the wallet is asked.
    expect(
      startRefusal(session('closing', String(3 * XLM), String(3 * XLM)))
    ).toBe(alreadyStartedWords(practice))
    expect(startRefusal({ status: 'closing', tokens: [] })).toBe(
      ALREADY_STARTED
    )
  })

  it('says the server’s refusals in the reader’s words', () => {
    expect(startRefusalWords('TAB_NO_ACCOUNT')).toBe(NOTHING_TO_WITHDRAW)
    expect(startRefusalWords('CHAIN_V2_DISABLED')).toBe(WITHDRAW_PAUSED)
    expect(startRefusalWords('TAB_READER_UNVERIFIED')).toBe(
      'Link your wallet to your Quilltip account first.'
    )
    expect(startRefusalWords('SOMETHING_NEW')).toBe(
      'Quilltip could not prepare the withdrawal.'
    )
  })
})

describe('a start that stopped', () => {
  it('says what Stellar testnet shows of a withdrawal, and never that this one started', () => {
    expect(startOutcomeView('failed', false)).toEqual({
      body: 'This did not go through. Stellar testnet shows no withdrawal under way. You can try again.',
      action: 'try-again',
    })
    expect(startOutcomeView('expired', false)).toEqual({
      body: 'This timed out. Stellar testnet shows no withdrawal under way. You can try again.',
      action: 'try-again',
    })
    // One that waits was started elsewhere: no second one is offered.
    for (const end of ['failed', 'expired'] as const)
      expect(startOutcomeView(end, true)).toEqual({
        body: 'A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks.',
        action: 'none',
      })
    expect(CANCELLED_AND_STARTED).toEqual({
      body: 'This request was cancelled, so it was not sent. A withdrawal of your balance has already started. The money you added can be withdrawn once it unlocks.',
      action: 'none',
    })
    expect(STILL_CHECKING_START).toBe(
      'Still checking your withdrawal on Stellar testnet. It is taking longer than usual, so this page cannot say yet whether it started. You can wait, or close this. If it started, your balance will show it.'
    )
  })

  it('stopped before it was sent: it says why, and offers a way on', () => {
    // Declining is the reader's choice: no message.
    expect(startFailureView({ kind: 'cancelled' })).toBeNull()
    expect(
      startFailureView({ kind: 'wrong-network', when: 'after', network: null })
    ).toMatchObject({ action: 'try-again' })
    expect(
      startFailureView({ kind: 'refused', message: ALREADY_STARTED })?.body
    ).toContain(ALREADY_STARTED)
  })
})

describe('a start this tab sent', () => {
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

  it('is noted as a start before it is sent: kind, address, hash and time bound, no key and no amount', async () => {
    const storage = memoryStorage()
    let whileSending: unknown = null
    const hash = await sendNotedWithdrawal({
      kind: 'start',
      address: ADDRESS,
      preparedHash: 'tx-start',
      maxTime,
      nothingSent: true,
      submit: async () => {
        // A reload at this moment reads the note.
        whileSending = JSON.parse(storage.items.get(SENT_WITHDRAWAL_KEY)!)
        return 'tx-start'
      },
      storage,
    })
    expect(hash).toBe('tx-start')
    const note = {
      kind: 'start',
      address: ADDRESS,
      hash: 'tx-start',
      maxTime,
      nothingSent: true,
    }
    expect(whileSending).toEqual(note)
    expect(JSON.parse(storage.items.get(SENT_WITHDRAWAL_KEY)!)).toEqual(note)
    expect(sentWithdrawal(ADDRESS, NOW, storage, 'start')).toEqual(note)
  })

  it('is followed by the start only, never by the withdrawal after the unlock, and the other way round', () => {
    const storage = memoryStorage()
    noteSentWithdrawal(
      {
        kind: 'start',
        address: ADDRESS,
        hash: 'tx-start',
        maxTime,
        nothingSent: true,
      },
      storage
    )
    expect(peekSentWithdrawal(ADDRESS, NOW, storage, 'start')?.hash).toBe(
      'tx-start'
    )
    // The withdrawal flow neither follows nor forgets it.
    expect(peekSentWithdrawal(ADDRESS, NOW, storage)).toBeNull()
    expect(sentWithdrawal(ADDRESS, NOW, storage)).toBeNull()
    expect(sentWithdrawal(ADDRESS, NOW, storage, 'withdraw')).toBeNull()
    expect(storage.items.size).toBe(1)
    // A withdrawal's note is not a start's.
    noteSentWithdrawal(
      { address: ADDRESS, hash: 'tx-withdraw', maxTime, nothingSent: false },
      storage
    )
    expect(sentWithdrawal(ADDRESS, NOW, storage, 'start')).toBeNull()
    expect(sentWithdrawal(ADDRESS, NOW, storage)?.hash).toBe('tx-withdraw')
    // Another reader in this tab, or past its time bound: not followed.
    noteSentWithdrawal(
      {
        kind: 'start',
        address: ADDRESS,
        hash: 'tx-start',
        maxTime,
        nothingSent: true,
      },
      storage
    )
    expect(sentWithdrawal('GOTHER', NOW, storage, 'start')).toBeNull()
    expect(
      sentWithdrawal(ADDRESS, maxTime * 1000 + 61_000, storage, 'start')
    ).toBeNull()
    expect(storage.items.size).toBe(0)
  })

  it('is cleared when its send throws, so Try again prepares a new one', async () => {
    const storage = memoryStorage()
    await expect(
      sendNotedWithdrawal({
        kind: 'start',
        address: ADDRESS,
        preparedHash: 'tx-start',
        maxTime,
        nothingSent: true,
        submit: async () => {
          throw new Error('refused before the network took it')
        },
        storage,
      })
    ).rejects.toThrow('refused before the network took it')
    expect(storage.items.size).toBe(0)
    noteSentWithdrawal(
      {
        kind: 'start',
        address: ADDRESS,
        hash: 'tx-start',
        maxTime,
        nothingSent: true,
      },
      storage
    )
    clearSentWithdrawal('tx-start', storage)
    expect(sentWithdrawal(ADDRESS, NOW, storage, 'start')).toBeNull()
  })
})

describe('a start this tab sent, for the balance outside the sheet', () => {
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
  const sent = (storage: ReturnType<typeof memoryStorage>, userId?: string) =>
    sendNotedWithdrawal({
      kind: 'start',
      address: ADDRESS,
      userId,
      preparedHash: 'tx-start',
      maxTime,
      nothingSent: true,
      submit: async () => 'tx-start',
      storage,
    })

  it('is read by the account that sent it, and by no other account or none', async () => {
    const storage = memoryStorage()
    await sent(storage, 'reader')
    expect(peekSentStart('reader', NOW, storage)?.hash).toBe('tx-start')
    expect(peekSentStart('another-reader', NOW, storage)).toBeNull()
    expect(peekSentStart(null, NOW, storage)).toBeNull()
    // The sheet still follows it by the wallet's address.
    expect(sentWithdrawal(ADDRESS, NOW, storage, 'start')?.hash).toBe(
      'tx-start'
    )
  })

  it('is not read from a note that names no account', async () => {
    const storage = memoryStorage()
    await sent(storage)
    expect(peekSentStart('reader', NOW, storage)).toBeNull()
    expect(
      JSON.parse(storage.items.get(SENT_WITHDRAWAL_KEY)!)
    ).not.toHaveProperty('userId')
  })

  it('is a start only: a withdrawal after the unlock is never read as one', () => {
    const storage = memoryStorage()
    noteSentWithdrawal(
      {
        address: ADDRESS,
        userId: 'reader',
        hash: 'tx-withdraw',
        maxTime,
        nothingSent: false,
      },
      storage
    )
    expect(peekSentStart('reader', NOW, storage)).toBeNull()
  })

  it('lasts to its time bound and a minute, and peeking never forgets it', async () => {
    const storage = memoryStorage()
    await sent(storage, 'reader')
    const end = maxTime * 1000 + 60_000
    expect(peekSentStart('reader', end, storage)?.hash).toBe('tx-start')
    expect(peekSentStart('reader', end + 1, storage)).toBeNull()
    expect(storage.items.has(SENT_WITHDRAWAL_KEY)).toBe(true)
  })

  it('is held for the balance read once the network confirmed it: 15 minutes from then, past its time bound, for the page and for the sheet', async () => {
    const storage = memoryStorage()
    await sent(storage, 'reader')
    const at = NOW + 20_000
    confirmSentStart('tx-start', at, storage)
    const note = peekSentStart('reader', at, storage)!
    expect(note.confirmedAt).toBe(at)
    expect(sentWithdrawalEnds(note)).toBe(at + CONFIRMED_START_MS)
    const unconfirmedEnd = maxTime * 1000 + 60_000
    expect(at + CONFIRMED_START_MS).toBeGreaterThan(unconfirmedEnd)
    expect(peekSentStart('reader', unconfirmedEnd + 1, storage)?.hash).toBe(
      'tx-start'
    )
    // The sheet follows the same request for as long.
    expect(
      sentWithdrawal(ADDRESS, unconfirmedEnd + 1, storage, 'start')?.hash
    ).toBe('tx-start')
    expect(
      peekSentStart('reader', at + CONFIRMED_START_MS, storage)?.hash
    ).toBe('tx-start')
    expect(
      peekSentStart('reader', at + CONFIRMED_START_MS + 1, storage)
    ).toBeNull()
    // Confirmed once: a later poll of the same request does not extend it.
    confirmSentStart('tx-start', at + 60_000, storage)
    expect(peekSentStart('reader', at, storage)?.confirmedAt).toBe(at)
  })

  it('is confirmed by its own hash only, and a withdrawal after the unlock is never held as a start', async () => {
    const storage = memoryStorage()
    await sent(storage, 'reader')
    confirmSentStart('tx-other', NOW, storage)
    expect(peekSentStart('reader', NOW, storage)?.confirmedAt).toBeUndefined()
    noteSentWithdrawal(
      {
        address: ADDRESS,
        userId: 'reader',
        hash: 'tx-withdraw',
        maxTime,
        nothingSent: false,
      },
      storage
    )
    confirmSentStart('tx-withdraw', NOW, storage)
    expect(sentWithdrawal(ADDRESS, NOW, storage)?.confirmedAt).toBeUndefined()
  })

  it('says nothing more outside the sheet once the balance showed it, and the sheet still follows it', async () => {
    const storage = memoryStorage()
    await sent(storage, 'reader')
    confirmSentStart('tx-start', NOW, storage)
    markSentStartShown('tx-other', storage)
    expect(peekSentStart('reader', NOW, storage)?.hash).toBe('tx-start')
    markSentStartShown('tx-start', storage)
    expect(peekSentStart('reader', NOW, storage)).toBeNull()
    expect(sentWithdrawal(ADDRESS, NOW, storage, 'start')?.hash).toBe(
      'tx-start'
    )
    // A reload reads the mark from the tab's storage.
    expect(JSON.parse(storage.items.get(SENT_WITHDRAWAL_KEY)!)).toMatchObject({
      shown: true,
      confirmedAt: NOW,
    })
  })

  it('tells the page when it is written and when it is cleared, and no longer once the page stops listening', async () => {
    const storage = memoryStorage()
    let told = 0
    const stop = onSentWithdrawalChange(() => {
      told += 1
    })
    await sent(storage, 'reader')
    expect(told).toBe(1)
    // Another request's hash clears nothing, and tells nothing.
    clearSentWithdrawal('tx-other', storage)
    expect(told).toBe(1)
    clearSentWithdrawal('tx-start', storage)
    expect(told).toBe(2)
    expect(peekSentStart('reader', NOW, storage)).toBeNull()
    // A confirmation and a mark are told too, each once.
    await sent(storage, 'reader')
    confirmSentStart('tx-start', NOW, storage)
    confirmSentStart('tx-start', NOW, storage)
    markSentStartShown('tx-start', storage)
    markSentStartShown('tx-start', storage)
    expect(told).toBe(5)
    stop()
    clearSentWithdrawal('tx-start', storage)
    expect(told).toBe(5)
  })
})

describe('a read after the network’s confirmation', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('answers with the read when it comes in time', async () => {
    await expect(
      within(Promise.resolve('170000000'), 5_000, null)
    ).resolves.toBe('170000000')
  })

  it('goes on without a read that hangs or fails', async () => {
    vi.useFakeTimers()
    const hanging = within(new Promise<string>(() => {}), 5_000, null)
    await vi.advanceTimersByTimeAsync(4_999)
    let settled = false
    void hanging.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(hanging).resolves.toBeNull()
    vi.useRealTimers()
    await expect(
      within(Promise.reject(new Error('node down')), 5_000, null)
    ).resolves.toBeNull()
  })
})
