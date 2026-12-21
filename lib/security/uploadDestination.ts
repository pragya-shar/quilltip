// Imported by Convex functions and by proxy.ts: keep it free of browser, Next
// and Node-only imports.
/**
 * Where the browser sends an image upload (article images, covers, profile
 * photos): one path on the Convex deployment's HTTP-actions origin. One place
 * for every file that decides, so they cannot drift:
 *
 * - the route (`convex/http.ts`);
 * - the address an upload ticket carries (`convex/uploadIngress.ts`, from
 *   `CONVEX_SITE_URL`, which Convex provides);
 * - the page policy, `connect-src` (`lib/security/contentSecurityPolicy.ts`,
 *   built per request by `proxy.ts` from `NEXT_PUBLIC_CONVEX_URL`).
 *
 * The page knows only `NEXT_PUBLIC_CONVEX_URL`, so the policy derives the
 * HTTP-actions origin from it and needs no setting of its own.
 * `scripts/security/upload-destination.test.ts` compares the two.
 */

/** The upload route's path on the HTTP-actions origin. */
export const UPLOAD_PATH = '/image-upload'

const CLOUD_SUFFIX = '.convex.cloud'
const SITE_SUFFIX = '.convex.site'
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** The address the browser posts a file to, on this HTTP-actions origin. */
export function uploadAddress(siteUrl: string): string {
  return `${siteUrl}${UPLOAD_PATH}`
}

/**
 * The HTTP-actions origin of the deployment at `convexUrl`:
 *
 * - hosted, `https://<name>.convex.cloud` (a region may follow the name): the
 *   same host under `.convex.site`;
 * - a local backend, `http://127.0.0.1:<port>`: the next port, which
 *   `convex dev` picks first and the sign-in suite sets.
 *
 * Null for anything else. A custom domain does not name its HTTP-actions
 * origin, so it gets no entry rather than a guessed one.
 */
export function httpActionsOrigin(
  convexUrl: string | undefined
): string | null {
  if (!convexUrl?.trim()) return null
  let url: URL
  try {
    url = new URL(convexUrl.trim())
  } catch {
    return null
  }
  if (url.protocol === 'https:' && !url.port) {
    return url.hostname.endsWith(CLOUD_SUFFIX)
      ? `https://${url.hostname.slice(0, -CLOUD_SUFFIX.length)}${SITE_SUFFIX}`
      : null
  }
  if (url.protocol === 'http:' && url.port && LOOPBACK_HOSTS.has(url.hostname))
    return `http://${url.hostname}:${Number(url.port) + 1}`
  return null
}

/**
 * `connect-src` entries for uploads: the upload route's exact address, not the
 * whole origin. A path without a trailing slash matches only itself.
 */
export function uploadPolicySources(convexUrl: string | undefined): string[] {
  const origin = httpActionsOrigin(convexUrl)
  return origin ? [uploadAddress(origin)] : []
}
