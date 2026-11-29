// "Confirm it's you": the API screens call (shell/confirmYou.ts) and what
// the sheet says when confirming fails.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONFIRM_YOU_SHEET,
  confirmItsYou,
  isSignInAgain,
  markConfirmed,
  settleConfirm,
} from '@/shell/confirmYou'
import { sheetStack } from '@/shell/sheetStack'
import {
  CONFIRM_MESSAGES,
  confirmFailure,
} from '@/components/signin/sheets/confirmFailure'

afterEach(() => {
  settleConfirm('cancelled')
  sheetStack.closeAll()
})

describe('the refusal it answers', () => {
  it('is the server code SIGN_IN_AGAIN only', () => {
    expect(isSignInAgain({ data: 'SIGN_IN_AGAIN' })).toBe(true)
    for (const other of [
      { data: 'NOT_SIGNED_IN' },
      new Error('SIGN_IN_AGAIN'),
      'SIGN_IN_AGAIN',
      null,
      undefined,
    ])
      expect(isSignInAgain(other)).toBe(false)
  })
})

describe('confirmItsYou', () => {
  // The stack keeps a closed sheet for its exit (220 ms) before it leaves.
  const leave = () => vi.advanceTimersByTimeAsync(300)

  it('opens over what is open, and resolves confirmed only once the sheet has left', async () => {
    vi.useFakeTimers()
    try {
      sheetStack.open('pocket')
      let outcome: string | null = null
      void confirmItsYou().then((o) => (outcome = o))
      expect(sheetStack.isOpen(CONFIRM_YOU_SHEET)).toBe(true)
      expect(sheetStack.isOpen('pocket')).toBe(true)
      markConfirmed()
      sheetStack.close(CONFIRM_YOU_SHEET)
      await vi.advanceTimersByTimeAsync(100)
      // Still leaving: the caller cannot move focus yet.
      expect(outcome).toBeNull()
      await leave()
      expect(outcome).toBe('confirmed')
      expect(sheetStack.isOpen('pocket')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves cancelled when it closes without confirming', async () => {
    vi.useFakeTimers()
    try {
      const outcome = confirmItsYou()
      sheetStack.close(CONFIRM_YOU_SHEET)
      await leave()
      expect(await outcome).toBe('cancelled')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a second call while it is open joins the first', async () => {
    vi.useFakeTimers()
    try {
      const first = confirmItsYou()
      const second = confirmItsYou()
      expect(
        sheetStack.get().filter((e) => e.id === CONFIRM_YOU_SHEET && e.open)
      ).toHaveLength(1)
      markConfirmed()
      sheetStack.close(CONFIRM_YOU_SHEET)
      await leave()
      expect(await first).toBe('confirmed')
      expect(await second).toBe('confirmed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a confirm with no caller waiting counts for nothing later', async () => {
    vi.useFakeTimers()
    try {
      markConfirmed()
      const outcome = confirmItsYou()
      sheetStack.close(CONFIRM_YOU_SHEET)
      await leave()
      expect(await outcome).toBe('cancelled')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('what a failed confirm says', () => {
  it('a wrong password is about the password', () => {
    expect(confirmFailure({ data: 'INVALID_CREDENTIALS' })).toEqual({
      field: 'password',
      message: 'That password does not match.',
    })
  })
  it('never says the person is signed out, and always that nothing changed', () => {
    for (const error of [
      { data: 'TOO_MANY_ATTEMPTS' },
      new TypeError('Failed to fetch'),
      new Error('x'),
      { data: 'SOMETHING_ELSE' },
    ]) {
      const { message } = confirmFailure(error)
      expect(message).toContain('Nothing changed.')
      expect(message).not.toMatch(/signed out|not signed in/i)
    }
    expect(confirmFailure(new Error('x'), false).message).toBe(
      CONFIRM_MESSAGES.network
    )
  })
})
