/**
 * A signed-out writer's "Create a passkey and publish": when the sheet leads
 * with it, and what it says after a passkey that did not publish. Every
 * line says that nothing was published; none sends the writer elsewhere.
 */
import { describe, expect, it } from 'vitest'
import {
  PASSKEY_PUBLISH_WORDS as W,
  offersPasskey,
  passkeyPublishFailure,
} from '@/lib/drafts/passkeyPublish'
import type { LoaderState } from '@/lib/passkey/loader'

const offer = (input: Partial<Parameters<typeof offersPasskey>[0]> = {}) =>
  offersPasskey({
    signedOut: true,
    supported: true,
    registrationOpen: true,
    loader: 'ready',
    ...input,
  })

describe('offersPasskey', () => {
  it('leads with the passkey only signed out, with passkeys, registration open', () => {
    expect(offer()).toBe(true)
    expect(offer({ signedOut: false })).toBe(false)
    expect(offer({ supported: false })).toBe(false)
    expect(offer({ registrationOpen: false })).toBe(false)
  })

  it('waits while the switch is not answered, and only then', () => {
    expect(offer({ registrationOpen: undefined })).toBeUndefined()
    // Signed in or without passkeys, the answer is never waited for.
    expect(offer({ registrationOpen: undefined, signedOut: false })).toBe(false)
    expect(offer({ registrationOpen: undefined, supported: false })).toBe(false)
  })

  it('is the email sheet once the server refuses passkeys on this page', () => {
    expect(offer({ loader: 'unavailable' })).toBe(false)
    // Loading, failed (a press loads again) and a busy network still lead
    // with the passkey: the button says it waits.
    for (const loader of ['idle', 'loading', 'failed', 'busy'] as LoaderState[])
      expect(offer({ loader })).toBe(true)
  })
})

describe('passkeyPublishFailure', () => {
  it('a closed system sheet: no account, nothing published, the draft here', () => {
    expect(passkeyPublishFailure({ kind: 'cancelled' })).toBe(W.cancelled)
    expect(W.cancelled).toBe(
      'No account was made. Nothing was published. Your draft is still here.'
    )
  })

  it('a lost answer never says no passkey was made: it names the way back', () => {
    const words = passkeyPublishFailure({ kind: 'unknown' })
    expect(words).toBe(W.lost)
    expect(words).toContain('Your passkey was saved')
    expect(words).toContain('I have an account')
    expect(words).not.toContain('No passkey was made')
    expect(words).not.toContain('No account was made')
  })

  it.each([
    ['PASSKEY_EXISTS', W.exists],
    ['CREDENTIAL_IN_USE', W.exists],
    ['PASSKEY_NETWORK_FULL', W.networkFull],
    ['ACCOUNTS_PAUSED', W.paused],
    ['CHALLENGE_EXPIRED', W.tooLong],
    ['CHALLENGE_USED', W.tooLong],
    ['CHALLENGE_NOT_FOUND', W.tooLong],
    ['RATE_LIMITED', W.busy],
    ['PASSKEY_BUSY', W.busy],
    ['PASSKEY_UNAVAILABLE', W.notHere],
    ['ORIGIN_NOT_ALLOWED', W.notHere],
    ['ALREADY_SIGNED_IN', W.signedIn],
    ['SOMETHING_NEW', W.failed],
  ])('the server refuses with %s', (code, words) => {
    expect(passkeyPublishFailure({ kind: 'refused', code })).toBe(words)
  })

  it('every line after a press says nothing was published', () => {
    const lines = [
      passkeyPublishFailure({ kind: 'cancelled' }),
      passkeyPublishFailure({ kind: 'unsupported' }),
      passkeyPublishFailure({ kind: 'offline' }),
      passkeyPublishFailure({ kind: 'unknown' }),
      ...[
        'PASSKEY_EXISTS',
        'PASSKEY_NETWORK_FULL',
        'ACCOUNTS_PAUSED',
        'CHALLENGE_EXPIRED',
        'RATE_LIMITED',
        'PASSKEY_UNAVAILABLE',
        'ALREADY_SIGNED_IN',
        'OTHER',
      ].map((code) => passkeyPublishFailure({ kind: 'refused', code })),
    ]
    for (const line of lines) expect(line).toMatch(/[Nn]othing was published/)
  })

  it('no line carries chain words', () => {
    for (const line of Object.values(W))
      expect(line).not.toMatch(/stellar|wallet|contract|sign a|transaction/i)
  })
})
