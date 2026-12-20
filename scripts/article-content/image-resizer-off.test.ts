// Next's own matchers for `images.localPatterns` and `images.remotePatterns`.
import { hasLocalMatch } from 'next/dist/shared/lib/match-local-pattern'
import { hasRemoteMatch } from 'next/dist/shared/lib/match-remote-pattern'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { imageSources } from '../../lib/security/imageSources'

/**
 * The image resizer (/_next/image) is off (next.config.ts): no page uses it,
 * and a resizer that is on converts any image on an allowed host for any
 * visitor. With `unoptimized` Next answers the route 404; the empty pattern
 * lists leave a host's resizer nothing it may convert. Turning it on again is
 * a change to this test.
 */

const OWN = 'https://efficient-tern-39.convex.cloud'

async function imagesConfig() {
  vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', OWN)
  vi.resetModules()
  return (await import('../../next.config')).default.images
}

afterEach(() => vi.unstubAllEnvs())

describe('the image resizer is off', () => {
  it('next.config turns it off and sets nothing else for it', async () => {
    expect(await imagesConfig()).toEqual({
      unoptimized: true,
      remotePatterns: [],
      localPatterns: [],
    })
  })

  it('admits no image from any source pages load images from', async () => {
    const images = await imagesConfig()
    const addresses = imageSources(OWN).map(
      (source) =>
        `${source.protocol}://${source.hostname}${source.port ? `:${source.port}` : ''}${source.pathPrefix}photo.jpg`
    )
    expect(addresses).toHaveLength(5)
    for (const address of addresses) {
      expect(
        hasRemoteMatch(
          images?.domains ?? [],
          images?.remotePatterns ?? [],
          new URL(address)
        ),
        address
      ).toBe(false)
    }
  })

  it("admits none of the site's own files", async () => {
    const images = await imagesConfig()
    for (const path of ['/images/quilltip-cover.jpg', '/favicon.ico', '/']) {
      expect(hasLocalMatch(images?.localPatterns, path), path).toBe(false)
    }
  })
})
