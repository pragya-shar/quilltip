// "Confirm it's you": the API screens call (shell/confirmYou.ts) and what
// the sheet says when confirming fails.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONFIRM_YOU_SHEET,
  PENDING_ANSWER_LIMIT_MS,
  SIGN_IN_AGAIN,
  beginConfirm,
  confirmItsYou,
  endConfirm,
  isSignInAgain,
  type ConfirmYouProps,
} from '@/shell/confirmYou'
import { SIGN_IN_AGAIN as SERVER_SIGN_IN_AGAIN } from '@/convex/lib/freshSession'
import { sheetStack } from '@/shell/sheetStack'
import {
  CONFIRM_MESSAGES,
  confirmFailure,
} from '@/components/signin/sheets/confirmFailure'

// The stack keeps a closed sheet for its exit (220 ms) before it leaves.
const leave = () => vi.advanceTimersByTimeAsync(300)
const openCall = () =>
  (
    sheetStack
      .get()
      .filter((e) => e.id === CONFIRM_YOU_SHEET && e.open)
      .at(-1)?.props as ConfirmYouProps | undefined
  )?.call ?? -1

let detach: () => void
beforeEach(() => {
  vi.useFakeTimers()
  detach = sheetStack.attachHost()
})
afterEach(async () => {
  sheetStack.closeAll()
  await vi.advanceTimersByTimeAsync(300)
  detach()
  vi.useRealTimers()
})

describe('the refusal it answers', () => {
  it('is the server code SIGN_IN_AGAIN, thrown or returned', () => {
    expect(isSignInAgain({ data: 'SIGN_IN_AGAIN' })).toBe(true)
    expect(isSignInAgain({ ok: false, reason: 'SIGN_IN_AGAIN' })).toBe(true)
    for (const other of [
      { data: 'NOT_SIGNED_IN' },
      { ok: true, reason: 'SIGN_IN_AGAIN' },
      { ok: false, reason: 'ADDRESS_IN_USE' },
      new Error('SIGN_IN_AGAIN'),
      'SIGN_IN_AGAIN',
      null,
      undefined,
    ])
      expect(isSignInAgain(other)).toBe(false)
  })
  it('has one definition, the server’s', () => {
    expect(SIGN_IN_AGAIN).toBe(SERVER_SIGN_IN_AGAIN)
  })
})

describe('confirmItsYou', () => {
  it('opens over what is open, and resolves confirmed only once the server confirmed and the sheet has left', async () => {
    sheetStack.open('pocket')
    let outcome: string | null = null
    void confirmItsYou().then((o) => (outcome = o))
    expect(sheetStack.isOpen(CONFIRM_YOU_SHEET)).toBe(true)
    expect(sheetStack.isOpen('pocket')).toBe(true)
    const call = openCall()
    beginConfirm(call)
    expect(endConfirm(call, true)).toBe(true)
    sheetStack.close(CONFIRM_YOU_SHEET)
    await vi.advanceTimersByTimeAsync(100)
    // Still leaving: the caller cannot move focus yet.
    expect(outcome).toBeNull()
    await leave()
    expect(outcome).toBe('confirmed')
    expect(sheetStack.isOpen('pocket')).toBe(true)
  })

  it('resolves cancelled when it closes without a confirm', async () => {
    const outcome = confirmItsYou()
    sheetStack.close(CONFIRM_YOU_SHEET)
    await leave()
    expect(await outcome).toBe('cancelled')
  })

  it('a close while a confirm is on its way waits for the server’s answer', async () => {
    let outcome: string | null = null
    void confirmItsYou().then((o) => (outcome = o))
    const call = openCall()
    beginConfirm(call)
    sheetStack.close(CONFIRM_YOU_SHEET)
    await leave()
    expect(outcome).toBeNull()
    endConfirm(call, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(outcome).toBe('confirmed')
  })

  it('a second call while it is open joins the first', async () => {
    const first = confirmItsYou()
    const second = confirmItsYou()
    expect(
      sheetStack.get().filter((e) => e.id === CONFIRM_YOU_SHEET && e.open)
    ).toHaveLength(1)
    endConfirm(openCall(), true)
    sheetStack.close(CONFIRM_YOU_SHEET)
    await leave()
    expect(await first).toBe('confirmed')
    expect(await second).toBe('confirmed')
  })

  it('a call while a cancelled sheet is leaving opens a new one, and is not cancelled with it', async () => {
    const first = confirmItsYou()
    sheetStack.close(CONFIRM_YOU_SHEET)
    let outcome: string | null = null
    void confirmItsYou().then((o) => (outcome = o))
    expect(sheetStack.isOpen(CONFIRM_YOU_SHEET)).toBe(true)
    await leave()
    expect(await first).toBe('cancelled')
    expect(outcome).toBeNull()
    endConfirm(openCall(), true)
    sheetStack.close(CONFIRM_YOU_SHEET)
    await leave()
    expect(outcome).toBe('confirmed')
  })

  it('a late answer for an earlier call neither confirms nor closes the newer sheet', async () => {
    const first = confirmItsYou()
    const oldCall = openCall()
    beginConfirm(oldCall)
    sheetStack.close(CONFIRM_YOU_SHEET)
    await leave()
    endConfirm(oldCall, false)
    expect(await first).toBe('cancelled')
    let outcome: string | null = null
    void confirmItsYou().then((o) => (outcome = o))
    // The old call's answer arrives again, late: not this call's.
    expect(endConfirm(oldCall, true)).toBe(false)
    expect(sheetStack.isOpen(CONFIRM_YOU_SHEET)).toBe(true)
    sheetStack.close(CONFIRM_YOU_SHEET)
    await leave()
    expect(outcome).toBe('cancelled')
  })

  it('a call closed while pending and superseded by a new one still settles by its own answer', async () => {
    let first: string | null = null
    void confirmItsYou().then((o) => (first = o))
    const oldCall = openCall()
    beginConfirm(oldCall)
    sheetStack.close(CONFIRM_YOU_SHEET)
    await leave()
    let second: string | null = null
    void confirmItsYou().then((o) => (second = o))
    const newCall = openCall()
    expect(newCall).not.toBe(oldCall)
    // The first call's answer arrives now: it settles the first call only,
    // and does not close the newer sheet.
    expect(endConfirm(oldCall, true)).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(first).toBe('confirmed')
    expect(second).toBeNull()
    expect(sheetStack.isOpen(CONFIRM_YOU_SHEET)).toBe(true)
    sheetStack.close(CONFIRM_YOU_SHEET)
    await leave()
    expect(second).toBe('cancelled')
  })

  it('a close while pending gives up after the limit, and a later answer changes nothing', async () => {
    let outcome: string | null = null
    void confirmItsYou().then((o) => (outcome = o))
    const call = openCall()
    beginConfirm(call)
    sheetStack.close(CONFIRM_YOU_SHEET)
    await leave()
    // The limit counts from when the sheet left (220 ms after the close).
    await vi.advanceTimersByTimeAsync(PENDING_ANSWER_LIMIT_MS - 400)
    expect(outcome).toBeNull()
    await vi.advanceTimersByTimeAsync(500)
    expect(outcome).toBe('cancelled')
    expect(endConfirm(call, true)).toBe(false)
  })

  it('with no sheet host on the page, resolves cancelled at once and opens nothing', async () => {
    detach()
    expect(await confirmItsYou()).toBe('cancelled')
    expect(sheetStack.isOpen(CONFIRM_YOU_SHEET)).toBe(false)
    detach = sheetStack.attachHost()
  })
})

describe('what a failed confirm says', () => {
  it('a wrong password is about the password', () => {
    expect(confirmFailure({ data: 'INVALID_CREDENTIALS' })).toEqual({
      field: 'password',
      message: 'That password does not match.',
    })
  })
  it('each code has its words, and none says the person is signed out wrongly', () => {
    expect(confirmFailure({ data: 'TOO_MANY_ATTEMPTS' })).toEqual({
      field: null,
      message: CONFIRM_MESSAGES.tooMany,
    })
    expect(CONFIRM_MESSAGES.tooMany).not.toMatch(/hour/)
    expect(confirmFailure({ data: 'NOT_SIGNED_IN' }).message).toBe(
      'You are signed out. Nothing changed.'
    )
    expect(confirmFailure({ data: 'NO_PASSWORD' }).message).toBe(
      CONFIRM_MESSAGES.noPassword
    )
    for (const error of [new Error('x'), { data: 'SOMETHING_ELSE' }])
      expect(confirmFailure(error).message).toBe(CONFIRM_MESSAGES.generic)
  })
  it('a code decides, whatever the browser says of its connection', () => {
    for (const code of [
      'INVALID_CREDENTIALS',
      'TOO_MANY_ATTEMPTS',
      'NOT_SIGNED_IN',
      'NO_PASSWORD',
      'SOMETHING_ELSE',
    ])
      expect(confirmFailure({ data: code }, false), code).toEqual(
        confirmFailure({ data: code }, true)
      )
    expect(confirmFailure({ data: 'INVALID_CREDENTIALS' }, false)).toEqual({
      field: 'password',
      message: CONFIRM_MESSAGES.wrongPassword,
    })
  })
  it('a lost reply does not claim nothing changed', () => {
    for (const result of [
      confirmFailure(new TypeError('Failed to fetch')),
      confirmFailure(new Error('x'), false),
    ]) {
      expect(result.message).toBe(CONFIRM_MESSAGES.network)
      expect(result.message).not.toContain('Nothing changed')
    }
  })
})
