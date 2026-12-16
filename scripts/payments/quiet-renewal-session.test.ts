/**
 * The quiet renewal asked for one session pair (`renewPracticeKeyQuietly`'s
 * `forSession`, shell/firstTipBar.ts), as Balance asks it: nothing is asked
 * when the session token names another pair by then, and that call leaves
 * no wait behind for the pair it was asked for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real lock, watched: a renewal that goes on asks for it at once, in
// the same call, so whether one went on is known without waiting.
vi.mock('@/lib/browser/crossTabLock', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('@/lib/browser/crossTabLock')>()
  return { ...real, withCrossTabLock: vi.fn(real.withCrossTabLock) }
})

import { withCrossTabLock } from '@/lib/browser/crossTabLock'
import { paymentsStore } from '@/lib/payments/store'
import { firstTip } from '@/shell/firstTip'
import { renewPracticeKeyQuietly, resetQuietRenewal } from '@/shell/firstTipBar'
import { giftMark } from '@/components/newcomer/giftMark'
import { resetKeyAsks } from '@/components/newcomer/practiceHere'
import {
  installNewcomerServices,
  type GiftKeyResult,
  type NewcomerServices,
} from '@/components/newcomer/services'

const READER = 'reader-a'
const MINE = `${READER}|s1`

function memoryStorage() {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  }
}

/** A key this browser held for the reader, ended a minute ago. */
function services() {
  return {
    account: () => READER,
    forgetGiftKey: async () => {},
    registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => ({ ok: true })),
    giftKey: vi.fn(
      async () => ({ held: true, endsAt: Date.now() - 60_000 }) as const
    ),
  }
}

beforeEach(() => {
  vi.mocked(withCrossTabLock).mockClear()
  vi.stubGlobal('window', { localStorage: memoryStorage() })
  resetQuietRenewal()
  firstTip.setEnabled(true)
  giftMark.set(READER)
  // The token as the store reads it: set below, never read from storage.
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  paymentsStore.setSession(MINE)
})
afterEach(() => {
  paymentsStore.setSession(null)
  firstTip.setEnabled(false)
  resetKeyAsks()
  installNewcomerServices(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a quiet renewal asked for one session', () => {
  it('asks nothing when the token names another session, and then asks for its own', async () => {
    const live = services()
    installNewcomerServices(live as unknown as NewcomerServices)
    renewPracticeKeyQuietly(0, 'reader-b|s2')
    // Stopped in the call itself: no lock asked for, so no key either.
    expect(withCrossTabLock).not.toHaveBeenCalled()
    // The refused call kept no wait for this session.
    renewPracticeKeyQuietly(0, MINE)
    expect(withCrossTabLock).toHaveBeenCalledTimes(1)
    await vi.waitFor(() =>
      expect(live.registerGiftKey).toHaveBeenCalledTimes(1)
    )
  })
})
