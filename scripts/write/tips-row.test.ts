/**
 * The Publish sheet's Tips row before publishing, over every state: the
 * share is said only where this person can turn tips on here, and "Not
 * available right now" wins over any share line.
 */
import { describe, expect, it } from 'vitest'
import {
  PASSKEY_TIPS_NOT_YET,
  tipsRowWords,
  type TipsRowInput,
} from '@/lib/drafts/tipsRow'
import {
  SIGNED_OUT_TIPS,
  TIPS_NOT_HERE,
  tipsBeforePublishing,
  type RegistrationState,
} from '@/lib/drafts/tipsRegistrar'

const KEEP = 'You keep 97.5% of every tip.'
const OFF_KEEP = `Off until you turn them on, right after publishing. ${KEEP}`

const REGISTRATIONS: Record<string, RegistrationState | null | undefined> = {
  loading: undefined,
  none: null,
  unavailable: { state: 'unavailable', published: false },
  notRegistered: { state: 'not_registered', published: false, next: 'publish' },
  pending: { state: 'pending', published: true },
  held: { state: 'held_for_review', published: true },
  registered: { state: 'registered', published: true, payoutOutdated: false },
}
const STAGES = [
  undefined,
  'none',
  'wallet',
  'setting-up',
  'ready',
  'failed',
] as const
const TURN_ON = [undefined, false, true] as const
const ADDRESS = [undefined, false, true] as const

/** The rule, written out once more as a table, case by case. */
function expected(i: TipsRowInput, registrationName: string): string | null {
  if (i.signedOut) return i.passkeyTurnOnTips === true ? KEEP : SIGNED_OUT_TIPS
  if (i.passkey === undefined) return null
  if (i.passkey === 'none' || i.passkey === 'wallet')
    return tipsBeforePublishing(i.registration, i.addressConfirmed)
  switch (registrationName) {
    case 'loading':
      return null
    case 'unavailable':
      return TIPS_NOT_HERE
    case 'pending':
      return 'Checking that tips are on. This can take a minute.'
    case 'held':
      return 'Quilltip is checking this request. Tips stay off until it is done.'
    case 'registered':
      return `On. ${KEEP}`
  }
  if (i.passkeyTurnOnTips === undefined) return null
  return i.passkeyTurnOnTips ? OFF_KEEP : PASSKEY_TIPS_NOT_YET
}

describe('tipsRowWords', () => {
  it('every state: the share only where this person can turn tips on', () => {
    let cases = 0
    for (const signedOut of [true, false])
      for (const passkey of STAGES)
        for (const [name, registration] of Object.entries(REGISTRATIONS))
          for (const passkeyTurnOnTips of TURN_ON)
            for (const addressConfirmed of ADDRESS) {
              const input: TipsRowInput = {
                signedOut,
                passkey,
                registration,
                addressConfirmed,
                passkeyTurnOnTips,
              }
              const words = tipsRowWords(input)
              expect(words, JSON.stringify(input)).toBe(expected(input, name))
              // Never a share beside "not available", and never for a
              // passkey writer who cannot turn tips on here.
              if (registration?.state === 'unavailable' && !signedOut)
                expect(words ?? '').not.toMatch(/97\.5%/)
              if (
                !signedOut &&
                (passkey === 'setting-up' ||
                  passkey === 'ready' ||
                  passkey === 'failed') &&
                passkeyTurnOnTips !== true &&
                registration?.state !== 'registered'
              )
                expect(words ?? '').not.toMatch(/97\.5%/)
              cases++
            }
    expect(cases).toBe(2 * 6 * 7 * 3 * 3)
  })

  it('signed out: the share only once passkey writers can turn tips on here', () => {
    const out = (passkeyTurnOnTips: boolean | undefined) =>
      tipsRowWords({
        signedOut: true,
        passkey: undefined,
        registration: undefined,
        addressConfirmed: undefined,
        passkeyTurnOnTips,
      })
    expect(out(true)).toBe(KEEP)
    expect(out(false)).toBe(SIGNED_OUT_TIPS)
    expect(out(undefined)).toBe(SIGNED_OUT_TIPS)
    expect(SIGNED_OUT_TIPS).not.toMatch(/%|keep/i)
  })

  it('a passkey writer where tips are not available: not available, with no share', () => {
    for (const passkeyTurnOnTips of TURN_ON)
      expect(
        tipsRowWords({
          signedOut: false,
          passkey: 'ready',
          registration: REGISTRATIONS.unavailable,
          addressConfirmed: undefined,
          passkeyTurnOnTips,
        })
      ).toBe(TIPS_NOT_HERE)
    expect(PASSKEY_TIPS_NOT_YET).not.toMatch(/%|keep/i)
  })
})
