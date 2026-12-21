/**
 * When the review of Add money says that the withdrawal it would cancel can
 * be made now: only on the network's own read for that request, while the
 * read is recent, and only when the withdraw sheet would go on from there.
 */
import { describe, expect, it } from 'vitest'
import { MAX_TIME_MARGIN_MS, STALE_MS } from '@/lib/addMoney/freshness'
import type { PreparedRequest, Reading } from '@/lib/addMoney/services'
import { withdrawalReady } from '@/lib/addMoney/withdrawalReady'
import { withdrawalReadyLine } from '@/lib/addMoney/words'
import { UNLOCK_DAYS } from '@/lib/pocket/startWithdrawal'

const UNLOCK = 1_000_000
const AT = 1_800_000_000_000

/** A request built at `AT`, with what the network showed of a wait. */
const request = (
  funding: PreparedRequest['funding'],
  over: Partial<PreparedRequest> = {}
) => ({
  prepared: {
    funding,
    maxTime: AT / 1000 + 300,
    ...over,
  } as PreparedRequest,
  preparedAt: AT,
})
const read = (simulationLedger: number, unlockLedger: number | null = UNLOCK) =>
  request({ simulationLedger, unlockLedger })

/** The balance read: being withdrawn, unlocked, 4 XLM of the reader's own. */
const reading = (over: Partial<Reading> = {}) =>
  ({
    userId: 'reader',
    address: 'GREADER',
    status: 'closing',
    confirmed: '40000000',
    available: '40000000',
    gift: '0',
    ledger: { sequence: UNLOCK, closedAt: AT },
    withdrawUnlockLedger: UNLOCK,
    ...over,
  }) as Reading

/** Ready, with nothing or with practice money left in the balance. */
const READY = { practiceStays: false }
const READY_PRACTICE_STAYS = { practiceStays: true }

describe('a withdrawal that can be made now', () => {
  it('is ready from its unlock ledger on, as the contract pays it, and not one ledger before', () => {
    expect(withdrawalReady(read(UNLOCK - 1), reading(), AT)).toBeNull()
    expect(withdrawalReady(read(UNLOCK), reading(), AT)).toEqual(READY)
    expect(withdrawalReady(read(UNLOCK + 1), reading(), AT)).toEqual(READY)
  })

  it('is never told by the balance read alone: with no record of the network’s read, or one with no wait or a running one, nothing is said', () => {
    expect(withdrawalReady(request(undefined), reading(), AT)).toBeNull()
    expect(withdrawalReady(read(UNLOCK, null), reading(), AT)).toBeNull()
    expect(
      withdrawalReady(read(UNLOCK, UNLOCK + 51_840), reading(), AT)
    ).toBeNull()
  })

  it('is not told from an old read: as old as makes the sheet build its request again, or too near its time bound', () => {
    const r = read(UNLOCK)
    expect(withdrawalReady(r, reading(), AT + STALE_MS)).toEqual(READY)
    expect(withdrawalReady(r, reading(), AT + STALE_MS + 1)).toBeNull()
    const short = request(
      { simulationLedger: UNLOCK, unlockLedger: UNLOCK },
      { maxTime: AT / 1000 + 60 }
    )
    const last = AT + 60_000 - MAX_TIME_MARGIN_MS
    expect(withdrawalReady(short, reading(), last)).toEqual(READY)
    expect(withdrawalReady(short, reading(), last + 1)).toBeNull()
  })

  it('is not offered while the withdraw sheet could not go on: the balance read is behind, or nothing of the reader’s own is left', () => {
    const now = (over: Partial<Reading>) =>
      withdrawalReady(read(UNLOCK), reading(over), AT)
    expect(withdrawalReady(read(UNLOCK), undefined, AT)).toBeNull()
    expect(now({ status: 'open' })).toBeNull()
    expect(now({ withdrawUnlockLedger: null })).toBeNull()
    expect(now({ ledger: { sequence: UNLOCK - 1, closedAt: AT } })).toBeNull()
    expect(now({ gift: '40000000' })).toBeNull()
  })

  it('tells when practice money stays in the balance, which a withdrawal never pays', () => {
    const now = (over: Partial<Reading>) =>
      withdrawalReady(read(UNLOCK), reading(over), AT)
    expect(now({ gift: '1' })).toEqual(READY_PRACTICE_STAYS)
    expect(now({ gift: '39999999' })).toEqual(READY_PRACTICE_STAYS)
    expect(now({ gift: '0' })).toEqual(READY)
    // An older answer does not say: never taken as none.
    expect(now({ gift: undefined })).toEqual(READY_PRACTICE_STAYS)
  })

  it('says what adding money does to it, and that the wait starts over', () => {
    expect(withdrawalReadyLine(UNLOCK_DAYS, false)).toBe(
      'Your balance can now be withdrawn to your wallet. Adding money cancels the withdrawal, and your balance stays here. To withdraw it later, you start again and wait about 3 days.'
    )
    expect(withdrawalReadyLine(UNLOCK_DAYS, true)).toBe(
      'The money you added can now be withdrawn to your wallet. Adding money cancels the withdrawal, and your balance stays here. To withdraw it later, you start again and wait about 3 days.'
    )
  })
})
