import { describe, expect, test } from 'vitest'
import { draftToShow } from '../../components/today/draftRow'

const DRAFT = {
  id: 'draft1',
  title: 'The year I stopped buying books',
  words: 812,
}

describe('the "Your draft" row', () => {
  test('shows the latest draft, and names one with no title', () => {
    expect(draftToShow(DRAFT)).toEqual(DRAFT)
    expect(draftToShow({ ...DRAFT, title: '' })?.title).toBe('Untitled draft')
    expect(draftToShow(null)).toBeNull()
    expect(draftToShow(undefined)).toBeUndefined()
  })
})
