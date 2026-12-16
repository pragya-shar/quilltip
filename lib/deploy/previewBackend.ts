import { productionDeploymentDenylist } from '../../convex/lib/networkGuard'

type PreviewEnv = Record<string, string | undefined>

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])
const CONVEX_HOST = /^([a-z0-9-]+)(?:\.[a-z0-9-]+)*\.convex\.(?:cloud|site)$/
const DEPLOYMENT_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const PREVIEW_BACKEND =
  /^https:\/\/([a-z0-9-]+)\.convex\.(?:cloud|site)\.?(?::443)?(?:[/?#]|$)/i
const DENYLIST_ENV = 'QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS'
const VERCEL_BUILD_SIGNALS = [
  'VERCEL_TARGET_ENV',
  'VERCEL_URL',
  'VERCEL_BRANCH_URL',
  'VERCEL_PROJECT_PRODUCTION_URL',
  'VERCEL_DEPLOYMENT_ID',
  'VERCEL_PROJECT_NAME',
  'VERCEL_HASH_SALT',
  'VERCEL_GIT_PROVIDER',
  'VERCEL_GIT_COMMIT_REF',
  'VERCEL_GIT_COMMIT_SHA',
]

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
  const environment = env.VERCEL_ENV?.trim().toLowerCase()
  const vercelBuild =
    // The Vercel build command sets this even when system variables are hidden.
    env.QUILLTIP_VERCEL_BUILD === '1' ||
    env.VERCEL?.trim() === '1' ||
    VERCEL_BUILD_SIGNALS.some(
      (name) => env[name]?.trim() || env[`NEXT_PUBLIC_${name}`]?.trim()
    )
  if (environment !== 'preview') {
    if (
      vercelBuild &&
      environment !== 'production' &&
      environment !== 'development'
    ) {
      throw new Error(
        'Vercel builds require a recognized VERCEL_ENV. Enable access to System Environment Variables in the Vercel project settings.'
      )
    }
    return
  }
  const extra = env[DENYLIST_ENV]
  if (
    extra !== undefined &&
    !extra
      .split(',')
      .every((name) => DEPLOYMENT_NAME.test(name.trim().toLowerCase()))
  ) {
    throw new Error(
      `${DENYLIST_ENV} must contain a comma-separated list of bare Convex deployment names. Omit the variable if there are no extra names.`
    )
  }
  const deployment = PREVIEW_BACKEND.exec(
    env.NEXT_PUBLIC_CONVEX_URL?.trim() ?? ''
  )?.[1]?.toLowerCase()
  if (!deployment || !DEPLOYMENT_NAME.test(deployment)) {
    throw new Error(
      'This preview build requires NEXT_PUBLIC_CONVEX_URL to be a non-production deployment’s own HTTPS Convex URL ' +
        '(https://<name>.convex.cloud or https://<name>.convex.site, without credentials or a custom port).'
    )
  }
  const live = productionDeploymentDenylist(extra)
  if (!live.has(deployment)) return
  const branch = env.VERCEL_GIT_COMMIT_REF?.trim()
  throw new Error(
    `This preview build${branch ? ` of ${branch}` : ''} would use the live Convex backend ${deployment}. ` +
      'Set NEXT_PUBLIC_CONVEX_URL for Preview to a non-production backend (docs/DEPLOYMENT.md, "Previews").'
  )
}
