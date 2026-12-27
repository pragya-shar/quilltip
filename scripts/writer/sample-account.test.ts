// The page of an account Quilltip made: it says so, and offers neither a
// person to follow nor a tip.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('@/components/read/read.css', () => ({}))
vi.mock('@/components/writer/writer.css', () => ({}))
vi.mock('next/link', () => import('../../e2e/fixtures/system/link'))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: () => {}, push: () => {}, prefetch: () => {} }),
  usePathname: () => '/nakamura_camila',
}))
vi.mock('@/components/writer/WriterAction', async () => {
  const { createElement } = await import('react')
  return { WriterAction: () => createElement('button', null, 'Follow') }
})
vi.mock('@/components/writer/OwnLines', () => ({ OwnLines: () => null }))

import { WriterView } from '@/components/writer/WriterView'
import { toWriterArticle, toWriterPage } from '@/components/writer/writerModel'

const NOTE =
  'Sample account. Quilltip made it to test the site. It is not a person.'
const view = (sample: boolean) => {
  const writer = toWriterPage({
    userId: 'u1' as never,
    username: 'nakamura_camila',
    name: 'Camila Nakamura',
    bio: 'Writes about the sea.',
    avatar: null,
    payTo: 'GPAYTO',
    ...(sample ? { sample } : {}),
  })
  const article = toWriterArticle(
    {
      articleId: 'a1' as never,
      slug: 'landfalls',
      title: 'Landfalls and Departures',
      href: '/nakamura_camila/landfalls',
      first: 'Landfall and Departure mark the rhythmical swing.',
      readMinutes: 8,
      publishedAt: Date.UTC(2026, 11, 9),
      updatedAt: 1,
      ...(sample ? { by: 'Joseph Conrad' } : {}),
    },
    Date.UTC(2026, 11, 27)
  )
  return renderToStaticMarkup(
    createElement(WriterView, {
      writer,
      articles: [article],
      more: false,
      shown: 10,
      lines: [],
      tipArticle: null,
      nothingToTip: false,
    })
  )
}
const words = (html: string) =>
  html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')

it('says that the account is no person, and who wrote the text', () => {
  const html = view(true)
  expect(words(html)).toContain(`Camila Nakamura ${NOTE}`)
  expect(words(html)).toContain('Joseph Conrad · 8 min')
  expect(html).not.toContain('Follow')
})

it("a person's page has neither the note nor another author", () => {
  const html = view(false)
  expect(html).not.toContain(NOTE)
  expect(words(html)).toContain('8 min · Dec 9')
  expect(html).toContain('Follow')
})
