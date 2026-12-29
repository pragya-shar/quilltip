import { describe, expect, it } from 'vitest'
import type { Id } from '@/convex/_generated/dataModel'
import {
  dockArticle,
  plainText,
  shownFrom,
  toWriterArticle,
  toWriterLine,
  toWriterPage,
} from '@/components/writer/writerModel'
import { loadWriter } from '@/components/writer/loadWriter'

const USER = 'u1' as Id<'users'>
const SOURCES = { storageOrigin: null }
const NOW = Date.UTC(2026, 10, 29, 12)

describe('what the writer typed', () => {
  it('is plain text: control and direction characters out, cut at a word', () => {
    expect(plainText('a‮bc\u0000d  e', 20)).toBe('a bc d e')
    expect(plainText('one two three four', 12)).toBe('one two…')
    expect(plainText(42, 10)).toBe('')
  })

  it('names the writer, with a first name, and keeps no picture from another host', () => {
    const page = toWriterPage(
      {
        userId: USER,
        username: 'noor',
        name: 'Noor Qasim',
        bio: '  ',
        avatar: 'https://elsewhere.example/a.png',
        payTo: null,
      },
      SOURCES
    )
    expect(page).toMatchObject({
      name: 'Noor Qasim',
      firstName: 'Noor',
      bio: null,
      avatar: null,
      avatarShown: null,
      href: '/noor',
    })
  })

  it('draws only the links the rule allows, as addresses', () => {
    const read = {
      userId: USER,
      username: 'noor',
      name: 'Noor Qasim',
      bio: null,
      avatar: null,
      payTo: null,
    }
    expect(toWriterPage(read, SOURCES).links).toEqual([])
    expect(
      toWriterPage(
        {
          ...read,
          links: [
            'https://noor.example/',
            'javascript:alert(1)',
            'http://noor.example/',
            'https://social.example/@noor',
          ],
        },
        SOURCES
      ).links
    ).toEqual([
      { href: 'https://noor.example/', host: 'noor.example', rest: '' },
      {
        href: 'https://social.example/@noor',
        host: 'social.example',
        rest: '/@noor',
      },
    ])
  })

  it('draws the small copy of the photo where there is one, and keeps the photo for the preview', () => {
    const storageOrigin = 'https://quiet-otter-123.convex.cloud'
    const stored = (id: string) => `${storageOrigin}/api/storage/${id}`
    const read = {
      userId: USER,
      username: 'noor',
      name: 'Noor Qasim',
      bio: null,
      avatar: stored('photo'),
      payTo: null,
    }
    const drawn = (avatarSmall?: string | null) => {
      const page = toWriterPage({ ...read, avatarSmall }, { storageOrigin })
      expect(page.avatar).toBe(stored('photo'))
      return page.avatarShown
    }
    expect(drawn(stored('small'))).toBe(stored('small'))
    expect(drawn(null)).toBe(stored('photo'))
    // A backend from before the copies sends no field.
    expect(drawn()).toBe(stored('photo'))
    expect(drawn('https://elsewhere.example/a.png')).toBe(stored('photo'))
  })
})

describe('an article row', () => {
  it('says minutes and date, and keeps the version for the tip bar', () => {
    const row = toWriterArticle(
      {
        articleId: 'a1' as Id<'articles'>,
        slug: 'light',
        title: 'The last keeper',
        href: '/noor/light',
        first: 'The keeper climbed the stairs.',
        readMinutes: 8.6,
        publishedAt: Date.UTC(2026, 10, 19),
        updatedAt: 5,
        contentVersion: 2,
      },
      NOW
    )
    expect(row).toMatchObject({
      minutes: '9 min',
      published: 'Nov 19',
      first: 'The keeper climbed the stairs.',
      version: { updatedAt: 5, contentVersion: 2 },
    })
    const page = toWriterPage(
      {
        userId: USER,
        username: 'noor',
        name: 'Noor Qasim',
        bio: null,
        avatar: null,
        payTo: 'GPAYTO',
      },
      SOURCES
    )
    expect(dockArticle(page, row)).toMatchObject({
      id: 'a1',
      tippable: true,
      writer: { firstName: 'Noor', username: 'noor', payTo: 'GPAYTO' },
    })
  })
})

describe('a tipped line', () => {
  it('reads "{n} readers" or "{n} tips", one in the singular', () => {
    const line = (label: 'tips' | 'readers', count: number) =>
      toWriterLine({
        passageId: 'p',
        text: 'The lamp was the only thing.',
        label,
        count,
        article: { title: 'The last keeper', href: '/noor/light' },
      }).figure
    expect(line('readers', 12)).toBe('12 readers')
    expect(line('tips', 3)).toBe('3 tips')
    expect(line('readers', 1)).toBe('1 reader')
    expect(line('tips', 1)).toBe('1 tip')
  })
})

describe('Show more articles', () => {
  it('shows 10, then steps of 10, at most 100; anything else is 10', () => {
    expect(shownFrom(undefined)).toBe(10)
    expect(shownFrom('20')).toBe(20)
    expect(shownFrom('25')).toBe(30)
    expect(shownFrom(['40', '90'])).toBe(40)
    expect(shownFrom('5000')).toBe(100)
    for (const bad of ['-10', 'x', '1.5', '']) expect(shownFrom(bad)).toBe(10)
  })
})

describe('loading the writer', () => {
  const reads = (o: {
    page?: unknown
    moved?: string | null | undefined
    slow?: boolean
  }) => ({
    page: () =>
      o.slow ? new Promise<never>(() => {}) : Promise.resolve(o.page as never),
    moved: () => Promise.resolve(o.moved),
  })

  it('finds a writer, a moved handle, or none', async () => {
    expect(await loadWriter('noor', reads({ page: { ok: 1 } }))).toEqual({
      kind: 'found',
      page: { ok: 1 },
    })
    expect(
      await loadWriter('old', reads({ page: null, moved: '/noor' }))
    ).toEqual({ kind: 'moved', to: '/noor' })
    expect(await loadWriter('x', reads({ page: null, moved: null }))).toEqual({
      kind: 'missing',
    })
  })

  it('is unreachable, never missing, when a read fails or is late', async () => {
    expect(await loadWriter('noor', reads({ page: undefined }))).toEqual({
      kind: 'unreachable',
    })
    expect(
      await loadWriter('old', reads({ page: null, moved: undefined }))
    ).toEqual({ kind: 'unreachable' })
    expect(await loadWriter('noor', reads({ slow: true }), 20)).toEqual({
      kind: 'unreachable',
    })
  })
})
