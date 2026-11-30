import { describe, expect, it } from 'vitest'
import { publishIntent } from '@/lib/auth/intent'
import { lead, publishesOnCreate } from '@/components/signin/sheets/signInLead'
import { writerLink } from '@/lib/drafts/writerLink'

// The sign-in sheet's line over the form. A newcomer's Publish that carries
// a name and link is published when the account is created in the sheet:
// the line says so and shows both, so whoever presses Create account sees
// what it does.

const draft = '/write/l-0b8a2c4e-5f61-4a7b-9c3d-2e1f0a9b8c7d'
const draftId = draft.slice('/write/'.length)
const withFields = publishIntent({
  path: draft,
  draftId,
  name: 'Noor Haddad',
  handle: 'noor_haddad',
})!
const plain = publishIntent({ path: draft, draftId })!

describe('the sign-in sheet over a Publish', () => {
  it('says, while creating, that the account publishes the draft under the name and link', () => {
    const words = lead(withFields, 'create')!
    expect(words).toBe(
      `Creating your account publishes this draft as Noor Haddad, at ${writerLink('noor_haddad')}.`
    )
    expect(publishesOnCreate(withFields)).toEqual({
      name: 'Noor Haddad',
      handle: 'noor_haddad',
    })
  })

  it('keeps the plain line while signing in: an existing account publishes nothing without a press', () => {
    expect(lead(withFields, 'sign-in')).toBe(
      'Sign in to publish. Your draft stays where it is.'
    )
  })

  it('keeps the plain line for a Publish with no name and link', () => {
    expect(publishesOnCreate(plain)).toBeNull()
    expect(lead(plain, 'create')).toBe(
      'Sign in to publish. Your draft stays where it is.'
    )
  })
  it('prints the name as the account saves it, without direction controls', () => {
    const turned = publishIntent({
      path: draft,
      draftId,
      name: 'Noor\u202e Haddad',
      handle: 'noor_haddad',
    })
    // The intent takes it (its cleaned form is a valid name).
    expect(turned).not.toBeNull()
    const words = lead(turned!, 'create')!
    expect(words).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/)
    expect(words).toContain('as Noor Haddad, at')
  })
})
