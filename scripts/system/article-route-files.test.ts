import { describe, expect, it } from 'vitest'
import {
  ARTICLE_ROUTE_ENTRY,
  ARTICLE_ROUTE_FILES_MAX,
  articleRouteFiles,
  articleRouteFilesFrom,
} from '@/shell/articleRouteFiles'

const manifest = (body: unknown) =>
  `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/(app)/(public)/[username]/[slug]/page"] = ${JSON.stringify(body)};\n`

const SHAPE = {
  entryJSFiles: {
    [ARTICLE_ROUTE_ENTRY]: ['static/chunks/a1.js', 'static/chunks/b_2-c.js'],
    '[project]/app/(app)/(public)/page': ['static/chunks/other.js'],
  },
  entryCSSFiles: {
    [ARTICLE_ROUTE_ENTRY]: [{ path: 'static/chunks/s1.css', inlined: false }],
  },
}

describe("the article route's static files", () => {
  it('are read from the manifest, styles first, as same-origin paths', () => {
    expect(articleRouteFilesFrom(manifest(SHAPE))).toEqual([
      '/_next/static/chunks/s1.css',
      '/_next/static/chunks/a1.js',
      '/_next/static/chunks/b_2-c.js',
    ])
  })

  it('are only static scripts and styles of this app, at most twelve', () => {
    const many = Array.from({ length: 20 }, (_, i) => `static/chunks/f${i}.js`)
    const files = articleRouteFilesFrom(
      manifest({
        entryJSFiles: {
          [ARTICLE_ROUTE_ENTRY]: [
            'https://elsewhere.example/x.js',
            'static/chunks/../../secret.js',
            'static/chunks/map.js.map',
            'static/media/font.woff2',
            ...many,
          ],
        },
        entryCSSFiles: { [ARTICLE_ROUTE_ENTRY]: [] },
      })
    )
    expect(files).toHaveLength(ARTICLE_ROUTE_FILES_MAX)
    for (const file of files)
      expect(file).toMatch(/^\/_next\/static\/chunks\/f\d+\.js$/)
  })

  it('are none when the manifest is missing or shaped otherwise', () => {
    expect(articleRouteFilesFrom('')).toEqual([])
    expect(articleRouteFilesFrom('module.exports = {}')).toEqual([])
    expect(articleRouteFilesFrom(manifest({}))).toEqual([])
    expect(
      articleRouteFilesFrom(
        manifest({ entryJSFiles: { [ARTICLE_ROUTE_ENTRY]: 'x' } })
      )
    ).toEqual([])
    expect(
      articleRouteFilesFrom('globalThis.__RSC_MANIFEST["/x"] = {not json')
    ).toEqual([])
    expect(articleRouteFiles('/no/such/build')).toEqual([])
  })
})
