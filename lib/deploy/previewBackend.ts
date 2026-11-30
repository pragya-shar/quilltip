// Loaded by next.config.ts (before every build, `next dev` and `next start`)
// and by the health report: keep it free of browser, Next and Node-only
// imports.
import { productionDeploymentDenylist } from '../../convex/lib/networkGuard'

/**
 * The backend a build uses is the `NEXT_PUBLIC_CONVEX_URL` it is built with
 * (Next.js inlines it), and the hosting project sets that value per
 * environment. A preview deployment that names the live backend writes to
 * it: a sign-up on a branch preview made a real account (#959). So a preview
 * build must name a non-production backend (docs/DEPLOYMENT.md, "Previews").
 */
export type PreviewBackendEnv = {
  /** Any other variable of the build environment (`process.env`). */
  [name: string]: string | undefined
  /** The hosting environment of this build: production, preview or development. */
  VERCEL_ENV?: string
  /** The branch the hosting provider builds; named in the refusal only. */
  VERCEL_GIT_COMMIT_REF?: string
  NEXT_PUBLIC_CONVEX_URL?: string
  /** Extra live deployment names (convex/lib/networkGuard.ts). */
  QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS?: string
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])
const CONVEX_SUFFIXES = ['.convex.cloud', '.convex.site']

/**
 * The Convex deployment a backend URL names: `name` for
 * `https://name.convex.cloud`, `local` for a backend on this machine, and
 * null for anything else (unset, malformed, or another host). Deployment
 * names are public.
 */
export function convexDeploymentName(
  url: string | null | undefined
): string | null {
  if (!url?.trim()) return null
  let host: string
  try {
    // As convex/lib/networkGuard.ts normalises a host: lower case, no IPv6
    // brackets, no trailing dots (`name.convex.cloud.` is the same host, and
    // the Convex client accepts it).
    host = new URL(url.trim()).hostname
      .toLowerCase()
      .replace(/^\[(.*)\]$/, '$1')
      .replace(/\.+$/, '')
  } catch {
    return null
  }
  if (LOCAL_HOSTS.has(host)) return 'local'
  for (const suffix of CONVEX_SUFFIXES) {
    if (host.endsWith(suffix)) {
      const name = host.slice(0, -suffix.length).split('.')[0]
      return name || null
    }
  }
  return null
}

/**
 * Why this build must stop, or null: a preview build whose backend is a live
 * deployment. Production, development and builds outside the hosting
 * provider (local, CI) are not checked here.
 */
export function previewBackendProblem(env: PreviewBackendEnv): string | null {
  if (env.VERCEL_ENV?.trim() !== 'preview') return null
  const name = convexDeploymentName(env.NEXT_PUBLIC_CONVEX_URL)
  if (!name) return null
  if (
    !productionDeploymentDenylist(
      env.QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS
    ).has(name)
  )
    return null
  const branch = env.VERCEL_GIT_COMMIT_REF?.trim()
  return (
    `This preview build${branch ? ` of ${branch}` : ''} would use ${name}, ` +
    'the backend of the released site, so a sign-up on the preview would make ' +
    'a real account there. Set NEXT_PUBLIC_CONVEX_URL for the Preview ' +
    'environment to a non-production backend in the hosting settings ' +
    '(docs/DEPLOYMENT.md, "Previews").'
  )
}

/** Stops the build, the dev server or `next start` on `previewBackendProblem`. */
export function assertPreviewBackend(env: PreviewBackendEnv): void {
  const problem = previewBackendProblem(env)
  if (problem) throw new Error(problem)
}
