// The page reloads, once, when its session token names another account
// with no sign-out between (lib/auth/accountMove.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Move = typeof import('@/lib/auth/accountMove')
let move: Move

beforeEach(async () => {
  // A fresh module per test: one page each.
  vi.resetModules()
  move = await import('@/lib/auth/accountMove')
})

/** A token whose subject is `sub` (the signature is not read here). */
const token = (sub: unknown) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

class Tab {
  values = new Map<string, string>()
  getItem(key: string) {
    return this.values.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.values.set(key, value)
  }
}

describe('the account a token names', () => {
  it('is the user part of the subject', () => {
    expect(move.tokenAccount(token('u1|s1'))).toBe('u1')
    expect(move.tokenAccount(token('u1|s2'))).toBe('u1')
  })

  it('is null for no token or one that does not read', () => {
    expect(move.tokenAccount(null)).toBeNull()
    expect(move.tokenAccount('not a token')).toBeNull()
    expect(move.tokenAccount('h.%%%.s')).toBeNull()
    expect(move.tokenAccount(token(7))).toBeNull()
    expect(move.tokenAccount(token(''))).toBeNull()
  })
})

describe('a move', () => {
  it('is one account to another', () => {
    expect(move.movedAccount('u1', 'u2')).toBe(true)
  })

  it('is not a refresh or a new session of the same account', () => {
    expect(move.movedAccount('u1', 'u1')).toBe(false)
  })

  it('is not a sign-in or a sign-out (the token was or becomes none)', () => {
    expect(move.movedAccount(null, 'u2')).toBe(false)
    expect(move.movedAccount('u1', null)).toBe(false)
    expect(move.movedAccount(null, null)).toBe(false)
  })
})

describe('reloading for a move', () => {
  it('reloads once on a page, however often it is asked', () => {
    const reload = vi.fn()
    const tab = new Tab()
    expect(move.reloadOnce('u1>u2', tab, reload, 1_000)).toBe(true)
    expect(move.reloadOnce('u1>u2', tab, reload, 1_001)).toBe(false)
    expect(move.reloadOnce('u2>u3', tab, reload, 1_002)).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload again for the same move just after its reload', async () => {
    const tab = new Tab()
    move.reloadOnce('u1>u2', tab, () => {}, 1_000)
    // The reloaded page: a new module, the same tab.
    vi.resetModules()
    const next: Move = await import('@/lib/auth/accountMove')
    const reload = vi.fn()
    expect(
      next.reloadOnce(
        'u1>u2',
        tab,
        reload,
        1_000 + next.ACCOUNT_MOVE_WINDOW_MS - 1
      )
    ).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('reloads for another move, or the same one after the window', async () => {
    const tab = new Tab()
    move.reloadOnce('u1>u2', tab, () => {}, 1_000)
    vi.resetModules()
    const second: Move = await import('@/lib/auth/accountMove')
    const reload = vi.fn()
    expect(second.reloadOnce('u2>u1', tab, reload, 2_000)).toBe(true)
    vi.resetModules()
    const third: Move = await import('@/lib/auth/accountMove')
    expect(
      third.reloadOnce(
        'u2>u1',
        tab,
        reload,
        2_000 + third.ACCOUNT_MOVE_WINDOW_MS
      )
    ).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('still reloads once with no session storage', () => {
    const reload = vi.fn()
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(move.reloadOnce('u1>u2', blocked, reload)).toBe(true)
    expect(move.reloadOnce('u1>u2', blocked, reload)).toBe(false)
    expect(move.reloadOnce('u1>u2', null, reload)).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
