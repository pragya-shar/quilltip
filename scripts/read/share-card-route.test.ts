import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { GET } from '../../app/(app)/(public)/p/[code]/card/route'
import { generateMetadata } from '../../app/(app)/(public)/p/[code]/page'
import {
  answerFixtureQuery,
  FIXTURE_SHARE_CODE,
  FIXTURE_SHARE_LINE,
} from '../perf/convex-fixture'

vi.mock('@/components/read/ArticleView', () => ({ ArticleView: () => null }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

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
  vi.mocked(readFile).mockClear()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const requestParams = (code: string) => ({ params: Promise.resolve({ code }) })
const getCard = (code: string) =>
  GET(new Request(`http://localhost/p/${code}/card`), requestParams(code))

test('a public card returns a cacheable 1200 by 630 PNG', async () => {
  const response = await getCard(FIXTURE_SHARE_CODE)
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toBe('image/png')
  expect(response.headers.get('Cache-Control')).toBe(
    'public, max-age=0, s-maxage=60, must-revalidate'
  )
  const bytes = new DataView(await response.arrayBuffer())
  expect(bytes.getUint32(0)).toBe(0x89504e47)
  expect(bytes.getUint32(16)).toBe(1200)
  expect(bytes.getUint32(20)).toBe(630)
})

test.each(['tokens.css', 'literata.woff'])(
  'reads %s again after a transient read failure',
  async (asset) => {
    vi.resetModules()
    const fs =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises'
      )
    const error = new Error('Temporary read failure')
    let attempts = 0
    vi.mocked(readFile).mockImplementation((path, options) => {
      if (String(path).endsWith(`/${asset}`) && ++attempts === 1)
        return Promise.reject(error)
      return fs.readFile(path, options)
    })
    try {
      const { shareCardResponse } =
        await import('../../components/read/ShareCardImage')
      await expect(shareCardResponse(FIXTURE_SHARE_CODE)).rejects.toThrow(error)
      const response = await shareCardResponse(FIXTURE_SHARE_CODE)
      expect(response.status).toBe(200)
      expect(new DataView(await response.arrayBuffer()).getUint32(0)).toBe(
        0x89504e47
      )
      expect(attempts).toBe(2)
    } finally {
      vi.mocked(readFile).mockImplementation(fs.readFile)
    }
  }
)

test('an unknown code returns a 404 without an image', async () => {
  const response = await getCard('aaaaaaaa')
  expect(response.status).toBe(404)
  expect(response.headers.get('Content-Type')).toBeNull()
  expect(response.headers.get('Cache-Control')).toBe('no-store')
})

test('a timed-out share read returns an uncacheable 503', async () => {
  vi.stubGlobal(
    'fetch',
    (_input: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason)
        )
      })
  )
  const response = await getCard(FIXTURE_SHARE_CODE)
  expect(response.status).toBe(503)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
})

test('a share names its card and line in Open Graph and Twitter metadata', async () => {
  const metadata = await generateMetadata(requestParams(FIXTURE_SHARE_CODE))
  const image = {
    url: `/p/${FIXTURE_SHARE_CODE}/card`,
    width: 1200,
    height: 630,
    alt: FIXTURE_SHARE_LINE,
  }
  expect(metadata.openGraph?.images).toEqual([image])
  expect(metadata.twitter?.images).toEqual([image])
  expect(metadata.twitter).toMatchObject({ card: 'summary_large_image' })
})
