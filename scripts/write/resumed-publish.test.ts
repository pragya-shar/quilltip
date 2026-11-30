/**
 * Back from signing in after a signed-out Publish: the typed name and link
 * go with the press only when that sign-in made the account, and the
 * sign-in sheet starts on the form the press asked for.
 */
import { describe, expect, it } from 'vitest'
import { keptFields, signInModeFor } from '@/lib/drafts/resumedPublish'

const typed = { name: 'Noor Haddad', handle: 'noor_haddad' }
const intent = { kind: 'publish', path: '/write/k1', draftId: 'k1' }

describe('the name and link kept through sign-in', () => {
  it('go with an account this sign-in made', () => {
    expect(
      keptFields({ intent: { ...intent, ...typed }, created: true })
    ).toEqual(typed)
  })

  it('never with any other account, or with nothing kept', () => {
    expect(keptFields(null)).toBeUndefined()
    expect(
      keptFields({ intent: { ...intent, ...typed }, created: false })
    ).toBeUndefined()
    expect(keptFields({ intent, created: true })).toBeUndefined()
    expect(
      keptFields({ intent: { ...intent, name: 'Noor' }, created: true })
    ).toBeUndefined()
    // Only a true `created` counts.
    expect(
      keptFields({
        intent: { ...intent, ...typed },
        created: 'yes' as unknown as boolean,
      })
    ).toBeUndefined()
  })
})

describe('the form the sign-in sheet starts with', () => {
  it("a newcomer's Publish makes an account; I have an account signs in", () => {
    expect(signInModeFor(typed)).toBe('create')
    expect(signInModeFor(null)).toBe('sign-in')
  })
})
