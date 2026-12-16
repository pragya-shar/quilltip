import { beforeEach, expect, test, vi } from 'vitest'

// The preview image of an article with no cover, and where a page's link
// tags point.
const reads = vi.hoisted(() => ({ article: null as unknown }))
vi.mock('@/lib/seo/publicContent', () => ({
  getPublishedArticle: async () => reads.article,
}))

const { GET } =
  await import('../../app/(app)/(public)/[username]/[slug]/card/route')
const { pageOrigin, SITE_ORIGIN } = await import('@/lib/seo/siteMetadata')

const card = () =>
  GET(new Request('http://localhost/tomas/ledger/card'), {
    params: Promise.resolve({ username: 'tomas', slug: 'ledger' }),
  })

beforeEach(() => {
  reads.article = {
    _id: 'a1',
    slug: 'ledger',
    title: 'The ledger',
    content: { type: 'doc', content: [] },
    author: { username: 'tomas', name: 'Tomás Reyes' },
  }
})

test('a published article has a 1200 by 630 PNG card', async () => {
  const response = await card()
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toBe('image/png')
  const bytes = new DataView(await response.arrayBuffer())
  expect(bytes.getUint32(16)).toBe(1200)
  expect(bytes.getUint32(20)).toBe(630)
})

test('an article that is not public has no card', async () => {
  reads.article = null
  const response = await card()
  expect(response.status).toBe(404)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
})

test('link tags name the preview deployment on a preview, the site elsewhere', () => {
  const branch = 'quilltip-git-branch.vercel.app'
  const build = 'quilltip-abc.vercel.app'
  expect(
    pageOrigin({
      VERCEL_ENV: 'preview',
      VERCEL_BRANCH_URL: branch,
      VERCEL_URL: build,
    })
  ).toBe(`https://${branch}`)
  expect(pageOrigin({ VERCEL_ENV: 'preview', VERCEL_URL: build })).toBe(
    `https://${build}`
  )
  for (const env of [
    {},
    { VERCEL_ENV: 'preview' },
    { VERCEL_ENV: 'production', VERCEL_URL: build },
  ])
    expect(pageOrigin(env)).toBe(SITE_ORIGIN)
})
