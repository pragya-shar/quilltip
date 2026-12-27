import { expect, it, vi } from 'vitest'
import {
  sessionEnd,
  refreshMatching,
  sessionEnds,
} from '../../lib/auth/sessionEnd'
import { setSigningOut } from '../../shell/signOut/state'

const pair = 'reader|synthetic'
const token = (sub: string) =>
  'fixture.' + btoa(JSON.stringify({ sub })) + '.fixture'

it.each(['SESSION_RETIRED', 'SESSION_EXPIRED'])(
  'recognizes only structured %s and refreshes the current session once',
  async (code) => {
    expect(sessionEnd({ data: code })).toBe(code)
    expect(sessionEnd(new Error(code))).toBeNull()
    const refresh = vi.fn(async () => {})
    await refreshMatching(
      pair,
      () => token(pair),
      () => pair,
      refresh
    )
    expect(refresh).toHaveBeenCalledOnce()
  }
)
it('leaves a newer stored session and a newer in-memory session alone', async () => {
  const refresh = vi.fn(async () => {})
  for (const other of [null, 'reader|new', 'other|new']) {
    await refreshMatching(
      pair,
      () => token(pair),
      () => other,
      refresh
    )
    await refreshMatching(
      pair,
      () => other && token(other),
      () => pair,
      refresh
    )
  }
  expect(refresh).not.toHaveBeenCalled()
})
it('a retirement during explicit sign-out hides the old pair once and leaves cleanup to sign-out', async () => {
  const refresh = vi.fn(async () => {})
  const update = vi.fn()
  const remove = sessionEnds.subscribe(update)
  setSigningOut(true)
  try {
    sessionEnds.report(pair)
    sessionEnds.report(pair)
    await refreshMatching(
      pair,
      () => token(pair),
      () => pair,
      refresh
    )
    expect(refresh).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledOnce()
    expect(sessionEnds.has(pair)).toBe(true)
    expect(sessionEnds.has('reader|next')).toBe(false)
  } finally {
    setSigningOut(false)
    remove()
  }
})

it('attributes a late action failure only to the dispatching pair', async () => {
  const { observeEnd } = await import('../../lib/auth/sessionEnd')
  let active = 'owner|old'
  const error = { data: 'SESSION_EXPIRED' }
  const call = observeEnd(
    () => active,
    async () => {
      throw error
    }
  )
  const first = call()
  active = 'owner|new'
  await expect(first).rejects.toBe(error)
  expect(sessionEnds.has(active)).toBe(false)
  setSigningOut(true)
  try {
    await expect(call()).rejects.toBe(error)
    expect(sessionEnds.has(active)).toBe(true)
  } finally {
    setSigningOut(false)
  }
})

it('overdue notifies listeners and requests a refresh for the token pair, and forgetDeadline notifies recovery', () => {
  const retry = vi.spyOn(sessionEnds, 'retry').mockImplementation(() => {})
  const update = vi.fn()
  const remove = sessionEnds.subscribe(update)
  const overdueToken = token('reader|overdue-check')
  try {
    sessionEnds.overdue(overdueToken)
    expect(sessionEnds.checking('reader|overdue-check', overdueToken)).toBe(
      true
    )
    expect(retry).toHaveBeenCalledWith('reader|overdue-check')
    expect(update).toHaveBeenCalledTimes(1)
    sessionEnds.forgetDeadline(overdueToken)
    expect(sessionEnds.checking('reader|overdue-check', overdueToken)).toBe(
      false
    )
    expect(update).toHaveBeenCalledTimes(2)
  } finally {
    remove()
    retry.mockRestore()
  }
})
