// "Confirm it's you": the API screens call (shell/confirmYou.ts) and what
// the sheet says when confirming fails.
import { afterEach, describe, expect, it } from 'vitest'
import {
  CONFIRM_YOU_SHEET,
  confirmItsYou,
  isSignInAgain,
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
  it('opens the sheet over what is open, and resolves confirmed when the sheet says so', async () => {
    sheetStack.open('pocket')
    const outcome = confirmItsYou()
    expect(sheetStack.isOpen(CONFIRM_YOU_SHEET)).toBe(true)
    // What was open stays open under it.
    expect(sheetStack.isOpen('pocket')).toBe(true)
    settleConfirm('confirmed')
    sheetStack.close(CONFIRM_YOU_SHEET)
    expect(await outcome).toBe('confirmed')
    expect(sheetStack.isOpen('pocket')).toBe(true)
  })

  it('resolves cancelled when the sheet closes any other way', async () => {
    const outcome = confirmItsYou()
    sheetStack.close(CONFIRM_YOU_SHEET)
    expect(await outcome).toBe('cancelled')
  })

  it('a second call while it is open joins the first', async () => {
    const first = confirmItsYou()
    const second = confirmItsYou()
    expect(
      sheetStack.get().filter((e) => e.id === CONFIRM_YOU_SHEET && e.open)
    ).toHaveLength(1)
    settleConfirm('confirmed')
    expect(await first).toBe('confirmed')
    expect(await second).toBe('confirmed')
  })

  it('the first outcome wins: a close after confirming changes nothing', async () => {
    const outcome = confirmItsYou()
    settleConfirm('confirmed')
    settleConfirm('cancelled')
    expect(await outcome).toBe('confirmed')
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
