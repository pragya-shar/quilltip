// A sign-in while a session is held ends that session first, and only a
// finished sign-out lets it start (lib/auth/signOutFirst.ts).
import { describe, expect, it } from 'vitest'
import {
  NOW_SIGNED_OUT,
  SWITCH_STOPPED,
  authFailure,
} from '@/lib/auth/authErrors'
import {
  SignOutUnfinished,
  signInAfterSignOut,
  signedOutFirst,
} from '@/lib/auth/signOutFirst'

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
    expect(steps).toEqual(['held?', 'sign out', 'held?'])
  })

  it('a client that kept the session: no sign-in', async () => {
    const { steps, signIn } = setup({ dropped: false })
    await expect(signIn('password', { email: 'y' })).rejects.toBeInstanceOf(
      SignOutUnfinished
    )
    expect(steps).toEqual(['held?', 'sign out', 'client dropped?', 'held?'])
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

describe('the words for a switch that stopped, and for one that failed after the sign-out', () => {
  it('say the earlier session is still here, or that this browser is signed out', () => {
    for (const mode of ['sign-in', 'create'] as const) {
      expect(authFailure(new SignOutUnfinished(true), mode).message).toBe(
        SWITCH_STOPPED.signedIn
      )
      expect(authFailure(new SignOutUnfinished(false), mode).message).toBe(
        SWITCH_STOPPED.signedOut
      )
    }
  })

  it('a wrong password after the earlier session ended also says this browser is signed out', async () => {
    const refused = Object.assign(new Error('refused'), {
      data: 'InvalidSecret',
    })
    const signIn = signInAfterSignOut(
      {
        held: () => !signedOut,
        signOut: async () => (signedOut = true),
        clientSignedOut: async () => true,
      },
      async () => {
        throw refused
      }
    )
    let signedOut = false
    const error = await signIn().catch((caught: unknown) => caught)
    expect(signedOutFirst(error)).toBe(true)
    const said = authFailure(error, 'sign-in')
    expect(said.message.endsWith(NOW_SIGNED_OUT)).toBe(true)
    expect(said.message).not.toBe(NOW_SIGNED_OUT)
  })

  it('a failure with no session held before says nothing of a sign-out', async () => {
    const signIn = signInAfterSignOut(
      {
        held: () => false,
        signOut: async () => true,
        clientSignedOut: async () => true,
      },
      async () => {
        throw new Error('refused')
      }
    )
    const error = await signIn().catch((caught: unknown) => caught)
    expect(signedOutFirst(error)).toBe(false)
    expect(authFailure(error, 'sign-in').message).not.toContain(NOW_SIGNED_OUT)
  })

  it('a sign-out that did not end, or a session held again, stops with what is held', async () => {
    let held = true
    const stopped = (
      first: Partial<Parameters<typeof signInAfterSignOut>[0]>
    ) =>
      signInAfterSignOut(
        {
          held: () => held,
          signOut: async () => true,
          clientSignedOut: async () => true,
          ...first,
        },
        async () => 'signed in'
      )().catch((caught: SignOutUnfinished) => caught.stillSignedIn)
    // The sign-out did not end: the earlier session is still here.
    expect(await stopped({ signOut: async () => false })).toBe(true)
    // It ended, and another tab signed in meanwhile: held again.
    expect(await stopped({ clientSignedOut: async () => true })).toBe(true)
    // It ended here, but the client kept the session past its limit.
    expect(
      await stopped({
        signOut: async () => ((held = false), true),
        clientSignedOut: async () => false,
      })
    ).toBe(false)
  })

  it('count as the connection’s for a screen with no copy of its own (a TypeError)', () => {
    expect(new SignOutUnfinished(false)).toBeInstanceOf(TypeError)
  })
})
