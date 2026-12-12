import { productionDeploymentDenylist } from '../../convex/lib/networkGuard'

type PreviewEnv = Record<string, string | undefined>

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])
const CONVEX_HOST = /^([a-z0-9-]+)(?:\.[a-z0-9-]+)*\.convex\.(?:cloud|site)$/

/** The public deployment name, or a coarse label for any other URL. */
export function backendDeployment(url: string | undefined): string {
  const address = url?.trim()
  if (!address) return 'unset'
  try {
    const host = new URL(address).hostname
      .toLowerCase()
      .replace(/^\[(.*)\]$/, '$1')
      .replace(/\.+$/, '')
    if (LOCAL_HOSTS.has(host)) return 'local'
    return CONVEX_HOST.exec(host)?.[1] ?? 'other'
  } catch {
    return 'other'
  }
}

/** Refuse hosted previews that could write to a released backend. */
export function assertPreviewBackend(env: PreviewEnv): void {
  if (env.VERCEL_ENV?.trim() !== 'preview') return
  const deployment = backendDeployment(env.NEXT_PUBLIC_CONVEX_URL)
  const live = productionDeploymentDenylist(
    env.QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS
  )
  if (!live.has(deployment)) return
  const branch = env.VERCEL_GIT_COMMIT_REF?.trim()
  throw new Error(
    `This preview build${branch ? ` of ${branch}` : ''} would use the live Convex backend ${deployment}. ` +
      'Set NEXT_PUBLIC_CONVEX_URL for Preview to a non-production backend (docs/DEPLOYMENT.md, "Previews").'
  )
}
