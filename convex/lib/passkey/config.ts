/**
 * Where passkeys may be made and used, per backend deployment.
 *
 * - `PASSKEY_RP_ID`: the relying party id the credentials are bound to (for
 *   example `quilltip.me`). Default: the host of `SITE_URL`.
 * - `PASSKEY_ORIGINS`: comma-separated origins allowed to run a ceremony.
 *   Default: the origin of `SITE_URL`.
 * - `PASSKEY_PREVIEW_ORIGINS`: comma-separated https origins of preview sites
 *   that share this backend but are not on the relying party (a Vercel
 *   preview host). Each is its own relying party, its own host: a passkey
 *   made there works only there.
 * - With `SITE_URL` local (or unset on a local backend), `localhost` is the
 *   relying party and any `http://localhost:<port>` or
 *   `http://127.0.0.1:<port>` origin is allowed (`127.0.0.1` cannot be a
 *   relying party id, so the browser refuses there).
 * - On a cloud deployment (`CONVEX_CLOUD_URL` not on this machine) an unset
 *   `SITE_URL` is never taken as local: passkeys are refused until it is set.
 *
 * A browser binds a credential to its relying party id and allows only an id
 * that is the page's own host or a registrable suffix of it, so a page on
 * another host (a preview deployment) cannot make or use a credential for
 * this site's id; and this backend accepts only its own origins.
 */
import { normalizeOrigin } from '../walletChallenge'

export type PasskeyConfig = {
  rpId: string
  rpName: string
  origins: string[]
  /** Origins that are their own relying party (`PASSKEY_PREVIEW_ORIGINS`). */
  previews: string[]
}

export const RP_NAME = 'Quilltip'

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/
const HOST = /^[a-z0-9.-]+$/

export class PasskeyConfigError extends Error {}

function isLocal(origin: string | null): boolean {
  return origin === null || LOCAL_ORIGIN.test(origin)
}

/** True on a deployment whose own address is not on this machine. */
export function onCloud(env: Record<string, string | undefined>): boolean {
  const url = env.CONVEX_CLOUD_URL?.trim()
  if (!url) return false
  try {
    const host = new URL(url).hostname
    return host !== '127.0.0.1' && host !== 'localhost'
  } catch {
    return true
  }
}

/** Reads the configuration; throws `PasskeyConfigError` when it is unusable. */
export function passkeyConfig(
  env: Record<string, string | undefined> = process.env
): PasskeyConfig {
  const site = env.SITE_URL ? normalizeOrigin(env.SITE_URL) : null
  if (env.SITE_URL && !site) {
    throw new PasskeyConfigError('SITE_URL is not an origin.')
  }
  if (!site && onCloud(env)) {
    throw new PasskeyConfigError('SITE_URL is not set on this deployment.')
  }
  const listed = (env.PASSKEY_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
  const origins: string[] = []
  for (const o of listed) {
    const n = normalizeOrigin(o)
    if (!n) throw new PasskeyConfigError(`PASSKEY_ORIGINS has "${o}".`)
    origins.push(n)
  }
  if (site && !origins.includes(site)) origins.push(site)

  // A local site, on localhost or 127.0.0.1, always uses the relying party
  // localhost: an IP address cannot be one.
  const rpId = (env.PASSKEY_RP_ID?.trim().toLowerCase() ||
    (site && !isLocal(site) ? new URL(site).hostname : 'localhost')) as string
  if (!HOST.test(rpId)) {
    throw new PasskeyConfigError('PASSKEY_RP_ID is not a host name.')
  }
  const previews: string[] = []
  for (const o of (env.PASSKEY_PREVIEW_ORIGINS ?? '').split(',')) {
    if (!o.trim()) continue
    const n = normalizeOrigin(o.trim())
    if (!n) throw new PasskeyConfigError(`PASSKEY_PREVIEW_ORIGINS has "${o}".`)
    if (new URL(n).protocol !== 'https:') {
      throw new PasskeyConfigError(`${n} is not https.`)
    }
    previews.push(n)
  }
  if (isLocal(site)) {
    if (rpId !== 'localhost') {
      throw new PasskeyConfigError(
        'A local site uses the relying party localhost.'
      )
    }
    if (previews.length > 0) {
      throw new PasskeyConfigError('A local site has no preview origins.')
    }
    return { rpId, rpName: RP_NAME, origins, previews }
  }
  if (origins.length === 0) {
    throw new PasskeyConfigError('No origin is allowed for passkeys.')
  }
  for (const o of origins) {
    const url = new URL(o)
    if (url.protocol !== 'https:') {
      throw new PasskeyConfigError(`${o} is not https.`)
    }
    const host = url.hostname
    if (host !== rpId && !host.endsWith(`.${rpId}`)) {
      throw new PasskeyConfigError(`${o} is not on ${rpId}.`)
    }
  }
  for (const o of previews) {
    if (origins.includes(o)) {
      throw new PasskeyConfigError(`${o} is listed twice.`)
    }
  }
  return { rpId, rpName: RP_NAME, origins, previews }
}

/** True when `origin` may run a ceremony under `cfg`. */
/**
 * A deployment on this machine for a site on this machine: the only place
 * passkey registration runs without the caller gate. A cloud deployment whose
 * site is set to localhost (a development deployment) is not local.
 */
export function isLocalDeployment(
  cfg: PasskeyConfig,
  env: Record<string, string | undefined>
): boolean {
  if (cfg.rpId !== 'localhost') return false
  // Unset (a test backend) is local; a value that is set must name this
  // machine, or it is taken as cloud, the safe side.
  const url = env.CONVEX_CLOUD_URL
  if (url === undefined) return true
  try {
    const host = new URL(url.trim()).hostname
    return host === '127.0.0.1' || host === 'localhost'
  } catch {
    return false
  }
}

export function originAllowed(cfg: PasskeyConfig, origin: string): boolean {
  const n = normalizeOrigin(origin)
  if (!n) return false
  if (cfg.origins.includes(n) || cfg.previews.includes(n)) return true
  return (
    cfg.rpId === 'localhost' &&
    cfg.origins.every((o) => LOCAL_ORIGIN.test(o)) &&
    LOCAL_ORIGIN.test(n)
  )
}

/**
 * The relying party a ceremony on `origin` uses: a preview origin's own host,
 * otherwise the site's. Call it only for an origin `originAllowed` accepts.
 */
export function rpIdFor(cfg: PasskeyConfig, origin: string): string {
  const n = normalizeOrigin(origin)
  return n && cfg.previews.includes(n) ? new URL(n).hostname : cfg.rpId
}
