/**
 * The sign-in form's words for a passkey failure
 * (components/signin/PasskeyChoice.tsx `passkeySignInFailure`).
 */
import { describe, expect, it } from 'vitest'
import { passkeySignInFailure } from '../../components/signin/PasskeyChoice'

describe('passkeySignInFailure', () => {
  it('says nothing for a closed sheet', () => {
    expect(passkeySignInFailure({ kind: 'cancelled' })).toBeNull()
  })

  it('tells an unknown outcome as the network failure it is for a sign-in', () => {
    const offline = passkeySignInFailure({ kind: 'offline' })
    const unknown = passkeySignInFailure({ kind: 'unknown' })
    expect(unknown).not.toBeNull()
    expect(unknown).toEqual(offline)
    expect(unknown!.code).toBe('PASSKEY_OFFLINE')
  })

  it('names an unrecognized passkey and a closed registration', () => {
    expect(
      passkeySignInFailure({ kind: 'refused', code: 'PASSKEY_NOT_RECOGNIZED' })!
        .code
    ).toBe('PASSKEY_NOT_RECOGNIZED')
    expect(
      passkeySignInFailure({ kind: 'refused', code: 'PASSKEY_UNAVAILABLE' })!
        .code
    ).toBe('PASSKEY_UNAVAILABLE')
  })
})
