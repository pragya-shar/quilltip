/// <reference types="vite/client" />
/**
 * The page policy admits the address an upload is really sent to. The two
 * sides read different settings: the ticket reads `CONVEX_SITE_URL`, which
 * Convex provides, and the policy reads `NEXT_PUBLIC_CONVEX_URL`. The browser
 * fixtures serve uploads from the page's own origin, so only this comparison
 * sees a difference.
 *
 * Each deployment below is a literal pair, as Convex gives it, so the test
 * does not repeat the derivation it checks. convex-test runs the real
 * `issueTicket`, `lib/upload` posts to the ticket through a stand-in request,
 * and the policy comes from the real `proxy()`.
 */
import { convexTest } from 'convex-test'
import { testReader } from '../chain/fixtures/liveCaller'
import type { ConvexReactClient } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import http from '../../convex/http'
import schema from '../../convex/schema'
import { uploadAvatarFile, uploadFile } from '../../lib/upload'
import {
  httpActionsOrigin,
  uploadPolicySources,
} from '../../lib/security/uploadDestination'
import { proxy } from '../../proxy'

const modules = import.meta.glob('../../convex/**/*.ts')
const PAGE = 'https://quilltip.test'

/** [case, NEXT_PUBLIC_CONVEX_URL, CONVEX_SITE_URL, VERCEL_ENV] */
const DEPLOYMENTS = [
  [
    'the deployed site',
    'https://example-deployment-123.convex.cloud',
    'https://example-deployment-123.convex.site',
    'production',
  ],
  [
    'a deployment in a named region',
    'https://example-deployment-123.eu-west-1.convex.cloud',
    'https://example-deployment-123.eu-west-1.convex.site',
    'production',
  ],
  [
    'a Vercel preview with its own backend',
    'https://preview-otter-1.convex.cloud/',
    'https://preview-otter-1.convex.site',
    'preview',
  ],
  [
    'a local production build',
    'http://127.0.0.1:3210',
    'http://127.0.0.1:3211',
    '',
  ],
] as const

/** Records where the file was posted, then fails as a lost connection. */
class RecordingRequest extends EventTarget {
  static sent: { method: string; url: string }[] = []
  upload = new EventTarget()
  open(method: string, url: string) {
    RecordingRequest.sent.push({ method, url })
  }
  setRequestHeader() {}
  send() {
    this.dispatchEvent(new Event('error'))
  }
}

async function signedInClient() {
  const t = convexTest(schema, modules)
  const userId = await t.run((ctx) =>
    ctx.db.insert('users', {
      email: 'writer@example.test',
      username: 'upload-writer',
      name: 'Upload Writer',
      createdAt: 1,
      updatedAt: 1,
    })
  )
  const writer = testReader(t, userId)
  return {
    action: (reference: FunctionReference<'action'>, args: object) =>
      writer.action(reference, args),
  } as unknown as ConvexReactClient
}

async function connectSrc(): Promise<string[]> {
  const response = await proxy(new NextRequest(`${PAGE}/pocket`))
  const policy = response.headers.get('content-security-policy') ?? ''
  return policy.match(/(?:^|; )connect-src ([^;]+)/)?.[1]?.split(' ') ?? []
}

/** Source matching as browsers do it, for sources with no wildcard. */
function admits(sources: string[], address: string): boolean {
  const target = new URL(address, PAGE)
  return sources.some((source) => {
    if (source === "'self'") return target.origin === PAGE
    const allowed = new URL(source)
    if (allowed.origin !== target.origin) return false
    if (allowed.pathname === '/') return true
    return allowed.pathname.endsWith('/')
      ? target.pathname.startsWith(allowed.pathname)
      : target.pathname === allowed.pathname
  })
}

beforeEach(() => {
  RecordingRequest.sent = []
  vi.stubGlobal('XMLHttpRequest', RecordingRequest)
  vi.stubEnv('NODE_ENV', 'production')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('the page policy and the upload ticket name one address', () => {
  it.each(DEPLOYMENTS)(
    '%s: article images and profile photos may be posted',
    async (_, convexUrl, siteUrl, vercelEnv) => {
      // The ticket's expiry is scheduled; it must not outlive the test.
      vi.useFakeTimers()
      vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', convexUrl)
      vi.stubEnv('CONVEX_SITE_URL', siteUrl)
      vi.stubEnv('VERCEL_ENV', vercelEnv)
      const client = await signedInClient()
      const file = new File(['image'], 'one.png', { type: 'image/png' })
      await uploadFile(file, client)
      await uploadAvatarFile(file, client)

      const post = { method: 'POST', url: `${siteUrl}/image-upload` }
      expect(RecordingRequest.sent).toEqual([post, post])
      const sources = await connectSrc()
      for (const { url } of RecordingRequest.sent)
        expect(admits(sources, url), `${url} in ${sources.join(' ')}`).toBe(
          true
        )
      // Nothing else on that origin, and no other deployment.
      expect(admits(sources, siteUrl)).toBe(false)
      expect(admits(sources, `${post.url}/other`)).toBe(false)
      expect(
        admits(sources, 'https://another-name-9.convex.site/image-upload')
      ).toBe(false)
      expect(sources.join(' ')).not.toContain('*')
    }
  )

  it('the backend serves the address: POST, and OPTIONS for the preflight', () => {
    const [source] = uploadPolicySources(DEPLOYMENTS[0][1])
    const path = new URL(source!).pathname
    for (const method of ['POST', 'OPTIONS'] as const)
      expect(http.lookup(path, method)?.[2], method).toBe(path)
  })
})

describe('httpActionsOrigin', () => {
  it.each([
    ['unset', undefined],
    ['empty', '  '],
    ['malformed', 'not a url'],
    ['a custom domain', 'https://api.example.test'],
    ['a name that only contains the suffix', 'https://a.convex.cloud.test'],
    ['the suffix alone', 'https://convex.cloud'],
    ['plain http on a hosted name', 'http://example-1.convex.cloud'],
    ['a hosted name with a port', 'https://example-1.convex.cloud:8443'],
    ['plain http on another machine', 'http://192.0.2.1:3210'],
    ['a local address with no port', 'http://127.0.0.1'],
  ])('adds no source for %s', (_, convexUrl) => {
    expect(httpActionsOrigin(convexUrl)).toBeNull()
    expect(uploadPolicySources(convexUrl)).toEqual([])
  })
})
