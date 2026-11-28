import { describe, expect, it } from 'vitest'
import { draftIntent, publishIntent } from '../../lib/drafts/signInIntent'

describe('the publish intent handed to the sign-in sheet', () => {
  it('names the editor address and the draft, as the sign-in package checks them', () => {
    const id = 'l-0f8fad5b-d9cb-469f-a165-70867728950e'
    expect(publishIntent({ path: `/write/${id}`, draftId: id })).toEqual({
      kind: 'publish',
      path: `/write/${id}`,
      draftId: id,
    })
    // The address as given: the page is matched without its query when
    // the intent is taken back (the sign-in package's rule).
    expect(publishIntent({ path: `/write/${id}?x=1`, draftId: id })!.path).toBe(
      `/write/${id}?x=1`
    )
  })

  it('is null for what the sheet would refuse', () => {
    expect(publishIntent({ path: 'write/x', draftId: 'x' })).toBeNull()
    expect(
      publishIntent({ path: '//elsewhere.example/x', draftId: 'x' })
    ).toBeNull()
    expect(publishIntent({ path: '/write/x', draftId: 'x y' })).toBeNull()
    expect(
      publishIntent({ path: '/write/x', draftId: 'x'.repeat(65) })
    ).toBeNull()
  })

  it('the draft intent: the same fields, its own kind', () => {
    expect(draftIntent({ path: '/write/k123', draftId: 'k123' })).toEqual({
      kind: 'draft',
      path: '/write/k123',
      draftId: 'k123',
    })
    expect(draftIntent({ path: 'nope', draftId: 'k123' })).toBeNull()
  })
})
