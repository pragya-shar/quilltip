import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import openGraphImage from '../../app/(app)/(public)/p/[code]/opengraph-image'
import { GET } from '../../app/(app)/(public)/p/[code]/card/route'
import { generateMetadata } from '../../app/(app)/(public)/p/[code]/page'
import {
  answerFixtureQuery,
  FIXTURE_SHARE_CODE,
  FIXTURE_SHARE_LINE,
} from '../perf/convex-fixture'

vi.mock('@/components/read/ArticleView', () => ({ ArticleView: () => null }))

vi.mock('@/lib/seo/publicContent', () => ({
  getPublishedArticle: async (username: string, slug: string) =>
    answerFixtureQuery('articles:getArticleBySlug', { username, slug })?.value,
  proxyAnsweredMissing: async () => false,
}))

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', 'http://127.0.0.1:3315')
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    expect(input).toBe('http://127.0.0.1:3315/api/query')
    expect(new Headers(init.headers).has('Authorization')).toBe(false)
    const { path, args } = JSON.parse(String(init.body))
    const value = answerFixtureQuery(path, args[0])?.value
    return Response.json({ status: 'success', value, logLines: [] })
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const requestParams = (code: string) => ({ params: Promise.resolve({ code }) })
const portrait = (props: ReturnType<typeof requestParams>) =>
  GET(new Request('http://localhost/p/k7m2p9qa/card'), props)

test.each([
  [openGraphImage, 1200, 630],
  [portrait, 1080, 1350],
] as const)(
  'a public card route returns a cacheable PNG',
  async (route, width, height) => {
    const response = await route(requestParams(FIXTURE_SHARE_CODE))
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('image/png')
    expect(response.headers.get('Cache-Control')).toContain('s-maxage=60')
    const png = await response.arrayBuffer()
    const bytes = new DataView(png)
    expect(bytes.getUint32(0)).toBe(0x89504e47)
    expect(bytes.getUint32(16)).toBe(width)
    expect(bytes.getUint32(20)).toBe(height)
  }
)

test.each([openGraphImage, portrait])(
  'an unknown code returns a 404 without an image',
  async (route) => {
    const response = await route(requestParams('aaaaaaaa'))
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Type')).toBeNull()
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  }
)

test.each([openGraphImage, portrait])(
  'a timed-out share read returns an uncacheable 503',
  async (route) => {
    vi.stubGlobal(
      'fetch',
      (_input: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason)
          )
        })
    )
    const response = await route(requestParams(FIXTURE_SHARE_CODE))
    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  }
)

test('a share names its card and line in Open Graph and Twitter metadata', async () => {
  const metadata = await generateMetadata(requestParams(FIXTURE_SHARE_CODE))
  const image = {
    url: `/p/${FIXTURE_SHARE_CODE}/opengraph-image`,
    width: 1200,
    height: 630,
    alt: FIXTURE_SHARE_LINE,
  }
  expect(metadata.openGraph?.images).toEqual([image])
  expect(metadata.twitter?.images).toEqual([image])
  expect(metadata.twitter).toMatchObject({ card: 'summary_large_image' })
})
