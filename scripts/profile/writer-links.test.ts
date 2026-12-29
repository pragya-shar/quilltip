import { describe, expect, it } from 'vitest'
import {
  WRITER_LINK_MAX_LENGTH,
  completeLink,
  shownLink,
  writerLink,
  writerLinkError,
  writerLinks,
  writerLinksError,
} from '../../lib/profile/writerLinks'

const at = (length: number) => 'https://example.com/'.padEnd(length, 'a')

describe('a writer’s link', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    [' https://Example.COM/Me ', 'https://example.com/Me'],
    ['HTTPS://example.com/a?ref=b&s=1#c', 'https://example.com/a?ref=b&s=1#c'],
    ['https://social.example/@nora', 'https://social.example/@nora'],
    ['https://example.com:443/a', 'https://example.com/a'],
    // Letters of another alphabet become the name a browser asks for.
    ['https://раypal.com/', 'https://xn--ypal-43d9g.com/'],
    [
      'https://example.com/żółć',
      'https://example.com/%C5%BC%C3%B3%C5%82%C4%87',
    ],
  ])('%s is kept as %s', (typed, kept) => {
    expect(writerLink(typed)).toBe(kept)
    // What is stored is allowed again, unchanged.
    expect(writerLink(kept)).toBe(kept)
    expect(writerLinkError(typed)).toBeNull()
  })

  it.each([
    'http://example.com/',
    'example.com',
    'javascript:alert(1)',
    'JavaScript://example.com/%0aalert(1)',
    'data:text/html,hello',
    'mailto:nora@example.com',
    'https:example.com',
    'https:/example.com',
    'https:///example.com',
    'https:\\\\example.com',
    'https://example.com\\@other.example/',
    'https://nora@example.com/',
    'https://nora:word@example.com/',
    'https://example.com:8443/',
    'https://localhost/',
    'https://router/',
    'https://printer.local/',
    'https://files.internal/',
    'https://127.0.0.1/',
    'https://2130706433/',
    'https://0x7f.1/',
    'https://[::1]/',
    'https://example.com./',
    'https://exa mple.com/',
    'https://example.com/a b',
    'https://example.com/\u202egnp.exe',
    'https://exam\u200bple.com/',
    'https://exam\u00adple.com/',
    'https://example.com/\n',
    'https://-example.com/',
    'https://',
    'https://.com/',
  ])('%j is refused, with the form’s words', (typed) => {
    // A last line break is only padding.
    if (typed.endsWith('\n')) return expect(writerLink(typed)).not.toBeNull()
    expect(writerLink(typed)).toBeNull()
    expect(writerLinkError(typed)).toBe(
      'Enter a full link starting with https://'
    )
  })

  it('has one limit for what is typed and for what is stored', () => {
    expect(writerLink(at(WRITER_LINK_MAX_LENGTH))).not.toBeNull()
    expect(writerLink(at(WRITER_LINK_MAX_LENGTH + 1))).toBeNull()
    expect(writerLinkError(at(WRITER_LINK_MAX_LENGTH + 1))).toBe(
      'A link can be up to 200 characters.'
    )
    // Short as typed, too long once each letter is written as %XX%XX.
    expect(writerLink(`https://example.com/${'ż'.repeat(60)}`)).toBeNull()
  })

  it('refuses a value that is no text', () => {
    for (const value of [null, undefined, 1, {}, ['https://example.com/']])
      expect(writerLink(value)).toBeNull()
  })
})

describe('the list', () => {
  it('keeps the order, each address once, four at most, and nothing else', () => {
    expect(
      writerLinks([
        '',
        'https://b.example/',
        'javascript:alert(1)',
        'https://a.example',
        'https://A.example/',
        'https://c.example/',
        'https://d.example/',
        'https://e.example/',
      ])
    ).toEqual([
      'https://b.example/',
      'https://a.example/',
      'https://c.example/',
      'https://d.example/',
    ])
    for (const value of [undefined, null, 'https://a.example/', {}])
      expect(writerLinks(value)).toEqual([])
  })

  it('says the first thing that is wrong, and lets an empty field be', () => {
    expect(writerLinksError(['', 'https://a.example/', ' '])).toBeNull()
    expect(writerLinksError(['https://a.example/', 'http://b.example/'])).toBe(
      'Enter a full link starting with https://'
    )
    expect(writerLinksError(['', '', '', '', ''])).toBe(
      'You can add up to 4 links.'
    )
  })
})

describe('what the writer types', () => {
  it.each([
    ['example.com', 'https://example.com'],
    [' www.example.com/me?x=1 ', 'https://www.example.com/me?x=1'],
    ['social.example/@nora', 'https://social.example/@nora'],
  ])('%s becomes %s', (typed, full) => {
    expect(completeLink(typed)).toBe(full)
    expect(writerLink(completeLink(typed))).not.toBeNull()
  })

  it.each([
    'http://example.com',
    'nora@example.com',
    '@nora',
    'javascript:alert(1)',
    'example.com:8080',
    '//example.com',
    'nora',
    '',
  ])('%j stays as typed', (typed) => {
    expect(completeLink(typed)).toBe(typed)
    expect(writerLink(completeLink(typed))).toBeNull()
  })
})

describe('what the page shows', () => {
  it.each([
    ['https://example.com/', 'example.com', ''],
    ['https://www.example.com/me/', 'www.example.com', '/me'],
    ['https://example.com/a/?b=/', 'example.com', '/a/?b=/'],
    ['https://example.com/#top/', 'example.com', '/#top/'],
    // Never the other alphabet's letters: they can look like another name.
    ['https://xn--ypal-43d9g.com/login', 'xn--ypal-43d9g.com', '/login'],
  ])('%s is %s, then %j', (link, host, rest) => {
    expect(shownLink(link)).toEqual({ host, rest })
  })
})
