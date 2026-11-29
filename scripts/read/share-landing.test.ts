import { describe, expect, it } from 'vitest'
import { SHARE_CODE_ALPHABET, SHARE_CODE_LENGTH } from '@/convex/shares'
import {
  SHARE_CODE_PATTERN,
  articleParts,
  isShareCode,
  landingOf,
  shareDescription,
  sharePath,
  type ResolvedShare,
} from '@/lib/share/landing'

// What a shared line's page does with each answer of `shares.resolve`.
const article = {
  id: 'a1',
  slug: 'the-ledger',
  title: 'The ledger',
  writerName: 'Tomás Reyes',
  href: '/tomas/the-ledger',
}
const passage = {
  passageId: 'p1',
  sentenceStart: 3,
  sentenceEnd: 3,
  startOffset: 120,
  endOffset: 168,
  text: 'She wrote down every coin she ever gave away.',
}
const resolved = (
  status: 'exact' | 'moved' | 'changed',
  line = status === 'changed' ? null : passage
): ResolvedShare => ({ status, article, passage: line })

describe('a share code', () => {
  it('is the backend’s alphabet and length', () => {
    expect(SHARE_CODE_PATTERN.source).toBe(
      `^[${SHARE_CODE_ALPHABET}]{${SHARE_CODE_LENGTH}}$`
    )
    expect(isShareCode('abcd2345')).toBe(true)
  })

  it('refuses anything else without a read', () => {
    for (const code of [
      '',
      'abcd234',
      'abcd23456',
      'ABCD2345',
      'abcdl234',
      'abcd0234',
      'abc/2345',
    ])
      expect(isShareCode(code), code).toBe(false)
  })
})

describe('the landing', () => {
  it('chooses the line for exact and moved, at its current place', () => {
    for (const status of ['exact', 'moved'] as const)
      expect(landingOf('abcd2345', resolved(status))).toEqual({
        kind: 'line',
        code: 'abcd2345',
        passage: { startOffset: 120, endOffset: 168, text: passage.text },
      })
  })

  it('opens the article with the notice when the line changed', () => {
    expect(landingOf('abcd2345', resolved('changed'))).toEqual({
      kind: 'changed',
      code: 'abcd2345',
    })
  })

  it('is not found for a null answer', () => {
    expect(landingOf('abcd2345', null)).toBeNull()
  })
})

describe('the link preview', () => {
  it('quotes the line in curly quotes', () => {
    const landing = landingOf('abcd2345', resolved('exact'))!
    expect(shareDescription(landing, 'An excerpt.')).toBe(
      '“She wrote down every coin she ever gave away.”'
    )
  })

  it('never quotes a changed line: the article’s own description', () => {
    const landing = landingOf('abcd2345', resolved('changed'))!
    expect(shareDescription(landing, 'An excerpt.')).toBe('An excerpt.')
  })

  it('shortens a long line inside the quotes', () => {
    const long = { ...passage, text: 'Word '.repeat(80).trim() + '.' }
    const landing = landingOf('abcd2345', resolved('exact', long))!
    const text = shareDescription(landing, '')
    expect(text.startsWith('“')).toBe(true)
    expect(text.endsWith('…”')).toBe(true)
    expect(text.length).toBeLessThanOrEqual(162)
  })
})

describe('addresses', () => {
  it('reads the article’s handle and slug from the answer', () => {
    expect(articleParts('/tomas/the-ledger')).toEqual({
      username: 'tomas',
      slug: 'the-ledger',
    })
    expect(articleParts('/t%C3%B3mas/a%20b')).toEqual({
      username: 'tómas',
      slug: 'a b',
    })
    for (const href of [
      'tomas/x',
      '/tomas',
      '/a/b/c',
      '//evil/x',
      '/a/b?x',
      '/%E0/x',
    ])
      expect(articleParts(href), href).toBeNull()
  })

  it('a line’s address is /p/<code>', () => {
    expect(sharePath('abcd2345')).toBe('/p/abcd2345')
  })
})
