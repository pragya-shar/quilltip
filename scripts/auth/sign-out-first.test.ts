// A sign-in while a session is held ends that session first, and only a
// finished sign-out lets it start (lib/auth/signOutFirst.ts).
import { describe, expect, it } from 'vitest'
import { AUTH_MESSAGES, authFailure } from '@/lib/auth/authErrors'
import { SignOutUnfinished, signInAfterSignOut } from '@/lib/auth/signOutFirst'

function setup({
  held = [true],
  signedOut = true,
  dropped = true,
}: { held?: boolean[]; signedOut?: boolean; dropped?: boolean } = {}) {
  const steps: string[] = []
  let asked = 0
  const signIn = signInAfterSignOut(
    {
      held: () => {
        steps.push('held?')
        return held[Math.min(asked++, held.length - 1)]!
      },
      signOut: async () => {
        steps.push('sign out')
        return signedOut
      },
      clientSignedOut: async () => {
        steps.push('client dropped?')
        return dropped
      },
    },
    async (provider: string, params: Record<string, string>) => {
      steps.push(`sign in ${provider} ${params.email}`)
      return { signingIn: true }
    }
  )
  return { steps, signIn }
}

describe('a sign-in with a session held', () => {
  it('signs out, sees the client drop the session, then signs in', async () => {
    const { steps, signIn } = setup({ held: [true, false] })
    await expect(signIn('password', { email: 'y' })).resolves.toEqual({
      signingIn: true,
    })
    expect(steps).toEqual([
      'held?',
      'sign out',
      'client dropped?',
      'held?',
      'sign in password y',
    ])
  })

  it('a sign-out that did not end: no sign-in', async () => {
    const { steps, signIn } = setup({ signedOut: false })
    await expect(signIn('password', { email: 'y' })).rejects.toBeInstanceOf(
      SignOutUnfinished
    )
    expect(steps).toEqual(['held?', 'sign out'])
  })

  it('a client that kept the session: no sign-in', async () => {
    const { steps, signIn } = setup({ dropped: false })
    await expect(signIn('password', { email: 'y' })).rejects.toBeInstanceOf(
      SignOutUnfinished
    )
    expect(steps).toEqual(['held?', 'sign out', 'client dropped?'])
  })

  it('a session held again by then (another tab signed in): no sign-in', async () => {
    const { steps, signIn } = setup({ held: [true, true] })
    await expect(signIn('password', { email: 'y' })).rejects.toBeInstanceOf(
      SignOutUnfinished
    )
    expect(steps).not.toContain('sign in password y')
  })
})

describe('a sign-in with no session held', () => {
  it('signs in at once, with no sign-out', async () => {
    const { steps, signIn } = setup({ held: [false] })
    await signIn('password', { email: 'y' })
    expect(steps).toEqual(['held?', 'sign in password y'])
  })
})

describe('the words for a sign-out that did not end', () => {
  it('are the connection copy, on signing in and on creating', () => {
    expect(authFailure(new SignOutUnfinished(), 'sign-in').message).toBe(
      AUTH_MESSAGES.network
    )
    expect(authFailure(new SignOutUnfinished(), 'create').message).toBe(
      AUTH_MESSAGES.networkCreate
    )
  })

  it('count as the connection’s for the reset page too (a TypeError)', () => {
    expect(new SignOutUnfinished()).toBeInstanceOf(TypeError)
  })
})
