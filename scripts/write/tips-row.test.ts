/**
 * The Publish sheet's Tips row before publishing, over every state: the
 * share is said only where this person can turn tips on here, and "Not
 * available right now" wins over any share line.
 */
import { describe, expect, it } from 'vitest'
import {
  PASSKEY_TIPS_NOT_YET,
  deskSaysShare,
  tipsRowWords,
  type TipsRowInput,
} from '@/lib/drafts/tipsRow'
import {
  SIGNED_OUT_TIPS,
  TIPS_NOT_HERE,
  tipsBeforePublishing,
  type RegistrationState,
} from '@/lib/drafts/tipsRegistrar'

/** On the passkey path the share is said with its network. */
const KEEP = 'You keep 97.5% of every tip. Stellar testnet. No cash value.'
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
const OFFER = [undefined, false, true] as const
const CLOSED = [undefined, false, true] as const

/** The rule, written out once more as a table, case by case. */
function expected(i: TipsRowInput, registrationName: string): string | null {
  if (i.signedOut)
    return i.passkeyOffer === true &&
      i.passkeyTurnOnTips === true &&
      i.passkeyClosed === false
      ? KEEP
      : SIGNED_OUT_TIPS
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
  if (i.passkeyClosed) return TIPS_NOT_HERE
  if (i.passkeyTurnOnTips === undefined || i.passkeyClosed === undefined)
    return null
  return i.passkeyTurnOnTips ? OFF_KEEP : PASSKEY_TIPS_NOT_YET
}

describe('tipsRowWords', () => {
  it('every state: the share only where this person can turn tips on', () => {
    let cases = 0
    for (const signedOut of [true, false])
      for (const passkey of STAGES)
        for (const [name, registration] of Object.entries(REGISTRATIONS))
          for (const passkeyTurnOnTips of TURN_ON)
            for (const addressConfirmed of ADDRESS)
              for (const passkeyOffer of OFFER)
                for (const passkeyClosed of CLOSED) {
                  const input: TipsRowInput = {
                    signedOut,
                    passkeyOffer,
                    passkeyClosed,
                    passkey,
                    registration,
                    addressConfirmed,
                    passkeyTurnOnTips,
                  }
                  const words = tipsRowWords(input)
                  expect(words, JSON.stringify(input)).toBe(
                    expected(input, name)
                  )
                  // Never a share beside "not available", never on a sheet
                  // that leads with email, and never for a passkey writer
                  // who cannot turn tips on here.
                  if (registration?.state === 'unavailable' && !signedOut)
                    expect(words ?? '').not.toMatch(/97\.5%/)
                  if (signedOut && passkeyOffer !== true)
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
                  // A page that cannot sign, or has not checked yet,
                  // promises no share before tips are on.
                  if (
                    passkeyClosed !== false &&
                    (signedOut ||
                      passkey === 'setting-up' ||
                      passkey === 'ready' ||
                      passkey === 'failed') &&
                    registration?.state !== 'registered'
                  )
                    expect(words ?? '').not.toMatch(/97\.5%/)
                  cases++
                }
    expect(cases).toBe(2 * 6 * 7 * 3 * 3 * 3 * 3)
  })

  it('signed out: the share only where the passkey leads and can turn tips on', () => {
    const out = (
      passkeyOffer: boolean | undefined,
      passkeyTurnOnTips: boolean | undefined
    ) =>
      tipsRowWords({
        signedOut: true,
        passkeyClosed: false,
        passkeyOffer,
        passkey: undefined,
        registration: undefined,
        addressConfirmed: undefined,
        passkeyTurnOnTips,
      })
    expect(out(true, true)).toBe(KEEP)
    expect(out(true, false)).toBe(SIGNED_OUT_TIPS)
    expect(out(true, undefined)).toBe(SIGNED_OUT_TIPS)
    // A sheet that leads with email: that writer has no way to turn tips
    // on here, so no share.
    expect(out(false, true)).toBe(SIGNED_OUT_TIPS)
    expect(out(undefined, true)).toBe(SIGNED_OUT_TIPS)
    expect(SIGNED_OUT_TIPS).not.toMatch(/%|keep/i)
  })

  it('a passkey writer where tips are not available: not available, with no share', () => {
    for (const passkeyTurnOnTips of TURN_ON)
      expect(
        tipsRowWords({
          signedOut: false,
          passkeyClosed: false,
          passkeyOffer: undefined,
          passkey: 'ready',
          registration: REGISTRATIONS.unavailable,
          addressConfirmed: undefined,
          passkeyTurnOnTips,
        })
      ).toBe(TIPS_NOT_HERE)
    expect(PASSKEY_TIPS_NOT_YET).not.toMatch(/%|keep/i)
  })
})

describe('deskSaysShare', () => {
  const on = { registration: true, turnOnTips: true }
  it('every state: only where this person can turn tips on with a passkey', () => {
    const avail = [
      undefined,
      { registration: false, turnOnTips: false },
      { registration: true, turnOnTips: false },
      { registration: false, turnOnTips: true },
      on,
    ]
    let cases = 0
    for (const signedOut of [true, false])
      for (const passkeysHere of [true, false])
        for (const passkey of STAGES)
          for (const availability of avail)
            for (const passkeyClosed of CLOSED) {
              const says = deskSaysShare({
                signedOut,
                passkeysHere,
                passkey,
                availability,
                passkeyClosed,
              })
              const want =
                availability?.turnOnTips === true &&
                passkeyClosed === false &&
                (signedOut
                  ? passkeysHere && availability.registration
                  : passkey === 'setting-up' ||
                    passkey === 'ready' ||
                    passkey === 'failed')
              expect(
                says,
                JSON.stringify({
                  signedOut,
                  passkeysHere,
                  passkey,
                  availability,
                  passkeyClosed,
                })
              ).toBe(want)
              cases++
            }
    expect(cases).toBe(2 * 2 * 6 * 5 * 3)
  })

  it('never for a writer with another account, nor where nothing can be signed', () => {
    for (const passkey of ['none', 'wallet', undefined] as const)
      expect(
        deskSaysShare({
          signedOut: false,
          passkeysHere: true,
          passkey,
          availability: on,
          passkeyClosed: false,
        })
      ).toBe(false)
    expect(
      deskSaysShare({
        signedOut: true,
        passkeysHere: true,
        passkey: undefined,
        availability: on,
        passkeyClosed: true,
      })
    ).toBe(false)
    expect(
      deskSaysShare({
        signedOut: true,
        passkeysHere: false,
        passkey: undefined,
        availability: on,
        passkeyClosed: false,
      })
    ).toBe(false)
  })
})
