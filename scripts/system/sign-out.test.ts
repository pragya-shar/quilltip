import { describe, expect, it, vi } from 'vitest'
import {
  SIGN_OUT_BEFORE,
  SIGN_OUT_CLEANUPS,
  SIGN_OUT_PACKAGES,
  SIGN_OUT_WARNINGS,
  runBeforeSignOut,
  runSignOutCleanups,
  signOutWarnings,
} from '@/shell/signOut'

describe('sign-out cleanups (shell/signOut)', () => {
  it('forgets the device’s mark of an accepted tip, so the next person sees the first-tip lines', async () => {
    const store: Record<string, string> = {
      'quilltip:tip-accepted-here': '1',
      theme: 'dark',
    }
    // A reload after the tip set the page's mark; sign-out with no reload.
    const attrs = new Set(['data-tip-accepted-here', 'data-theme'])
    vi.stubGlobal('document', {
      documentElement: { removeAttribute: (a: string) => void attrs.delete(a) },
    })
    vi.stubGlobal('localStorage', {
      removeItem: (k: string) => void delete store[k],
    })
    try {
      const mark = SIGN_OUT_CLEANUPS.find(
        (c) => c.name === 'the first tip mark'
      )!
      await mark.run({ unfinished: [] })
      expect(store).toEqual({ theme: 'dark' })
      // The next person in this tab sees the lines without a reload.
      expect([...attrs]).toEqual(['data-theme'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('has one file per package', () => {
    expect(Object.keys(SIGN_OUT_PACKAGES).sort()).toEqual([
      'newcomer',
      'ops',
      'pocket',
      'read',
      'resources',
      'search',
      'shelf',
      'signin',
      'today',
      'write',
      'writer',
      'you',
    ])
  })

  it('runs every cleanup, and one failure does not stop the rest', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ran: string[] = []
    const failed = await runSignOutCleanups([
      { name: 'a', run: () => void ran.push('a') },
      { name: 'b', run: () => Promise.reject(new Error('no')) },
      { name: 'c', run: async () => void ran.push('c') },
    ])
    expect(ran.sort()).toEqual(['a', 'c'])
    expect(failed).toEqual(['b'])
    quiet.mockRestore()
  })

  it('tells every cleanup which actions before sign-out did not finish', async () => {
    const told: unknown[] = []
    await runSignOutCleanups(
      [{ name: 'quick tips', run: (after) => void told.push(after) }],
      { unfinished: ['quick-tip keys'] }
    )
    expect(told).toEqual([{ unfinished: ['quick-tip keys'] }])
  })
})

describe('sign-out warnings', () => {
  it('says each sentence, and nothing for a check that fails or runs late', async () => {
    const said = await signOutWarnings(
      [
        { name: 'a', check: async () => '2 drafts are only on this device.' },
        { name: 'b', check: async () => null },
        { name: 'c', check: async () => '  ' },
        {
          name: 'd',
          check: async () => {
            throw new Error('no')
          },
        },
        {
          name: 'e',
          check: () => new Promise((r) => setTimeout(() => r('late'), 200)),
        },
      ],
      50
    )
    expect(said).toEqual(['2 drafts are only on this device.'])
  })

  it('gives every check who is signing out', async () => {
    const seen: (string | null)[] = []
    const said = await signOutWarnings(
      [
        {
          name: 'drafts',
          check: async ({ userId }) => {
            seen.push(userId)
            return userId === 'user-1'
              ? 'A draft is only on this device.'
              : null
          },
        },
      ],
      50,
      { userId: 'user-1' }
    )
    expect(seen).toEqual(['user-1'])
    expect(said).toEqual(['A draft is only on this device.'])
    // Not known: the check is asked with null.
    await signOutWarnings(
      [
        {
          name: 'drafts',
          check: async ({ userId }) => (seen.push(userId), null),
        },
      ],
      50
    )
    expect(seen).toEqual(['user-1', null])
  })

  it('has a warnings list in every package file', () => {
    // Newcomer: a first tip saved here and not sent, which it drops.
    // Write: words saved on this device and not yet in the account.
    expect(SIGN_OUT_WARNINGS.map((warning) => warning.name)).toEqual([
      'saved first tip',
      'words saved only on this device',
    ])
  })
})

describe('actions before sign-out', () => {
  it('runs every action at once with who is signing out, and drops one that fails or runs late', async () => {
    const started: string[] = []
    vi.useFakeTimers()
    const ended = vi.fn()
    const run = runBeforeSignOut(
      [
        {
          name: 'revoke',
          run: async ({ userId }) => void started.push(`revoke ${userId}`),
        },
        {
          name: 'fails',
          run: async () => {
            started.push('fails')
            throw new Error('offline')
          },
        },
        {
          name: 'late',
          run: () => {
            started.push('late')
            return new Promise((done) => setTimeout(done, 2000))
          },
        },
      ],
      { userId: 'user-1' },
      100
    )
    void run.then(ended)
    try {
      await vi.advanceTimersByTimeAsync(99)
      expect(ended).not.toHaveBeenCalled()
      // Never past the limit, whatever an action does.
      await vi.advanceTimersByTimeAsync(1)
      expect(ended).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
    expect(started).toEqual(['revoke user-1', 'fails', 'late'])
    expect((await run).sort()).toEqual(['fails', 'late'])
  })

  it('has the pocket package’s stop of quick-tips keys registered', () => {
    expect(SIGN_OUT_BEFORE.map((action) => action.name)).toEqual([
      'stop quick tips keys',
    ])
  })
})
