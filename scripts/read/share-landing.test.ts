import { describe, expect, it } from 'vitest'
import { SHARE_CODE_ALPHABET, SHARE_CODE_LENGTH } from '@/convex/shares'
import {
  SHARE_CODE_PATTERN,
  addressOnThisSite,
  articleParts,
  isShareCode,
  landingForBody,
  landingOf,
  shareDescription,
  shareCodeOfSegment,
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

describe('an address to share or copy', () => {
  const origin = 'https://quilltip.test'

  it('is a path on this site', () => {
    expect(addressOnThisSite('/p/abcd2345', origin)).toBe(
      'https://quilltip.test/p/abcd2345'
    )
    expect(addressOnThisSite('/tomas/the-ledger#s-3-1', origin)).toBe(
      'https://quilltip.test/tomas/the-ledger#s-3-1'
    )
  })

  it('never leaves the site', () => {
    for (const path of [
      '//evil.example/x',
      '/\\evil.example/x',
      '\\\\evil.example/x',
      '/\t/evil.example/x',
      '\t//evil.example/x',
      ' //evil.example/x',
      'javascript:alert(1)',
      'https://evil.example/x',
      'tomas/the-ledger',
      '/a\nb',
      '',
    ])
      expect(addressOnThisSite(path, origin), JSON.stringify(path)).toBeNull()
  })
})

describe('directional controls in the link preview', () => {
  it('are left out of the quoted line and of the article’s description', () => {
    const line = { ...passage, text: 'Go \u202Ehere\u202C now.' }
    expect(
      shareDescription(landingOf('abcd2345', resolved('exact', line))!, '')
    ).toBe('“Go here now.”')
    expect(
      shareDescription(
        landingOf('abcd2345', resolved('changed'))!,
        'An \u2067excerpt\u2069.'
      )
    ).toBe('An excerpt.')
  })
})

describe('one spelling of a code, and the landing for the rendered body', () => {
  it('reads a segment as the backend reads a code', () => {
    expect(shareCodeOfSegment('ABCD2345')).toBe('abcd2345')
    expect(shareCodeOfSegment(' abcd2345 ')).toBe('abcd2345')
    expect(shareCodeOfSegment('abcd2345')).toBe('abcd2345')
    expect(shareCodeOfSegment('abcd234')).toBeNull()
    expect(shareCodeOfSegment('ABCD234L')).toBeNull()
    expect(shareCodeOfSegment('a'.repeat(65))).toBeNull()
  })

  it('chooses the line only in the text version it was found in', () => {
    const line = {
      kind: 'line' as const,
      code: 'abcd2345',
      passage: { startOffset: 0, endOffset: 3, text: 'One' },
    }
    expect(landingForBody(line, 3, 3)).toBe(line)
    expect(landingForBody(line, 0, undefined)).toBe(line)
    expect(landingForBody(line, undefined, 7)).toBe(line)
    expect(landingForBody(line, 2, 3)).toEqual({
      kind: 'plain',
      code: 'abcd2345',
    })
    const changed = { kind: 'changed' as const, code: 'abcd2345' }
    expect(landingForBody(changed, 2, 3)).toBe(changed)
  })
})
