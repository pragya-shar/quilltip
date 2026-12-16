import { SITE_HOST } from '@/lib/profile/profileUrl'

/**
 * The host of the writer's page as Write shows it: the site's own on the
 * site, and on any other host the page is on (a preview or a local build)
 * that host, since the site's address leads to another deployment there,
 * where the handle is not. With no page (the server) the site's.
 */
export function writerLinkHost(
  host: string | undefined = typeof window === 'undefined'
    ? undefined
    : window.location.host
): string {
  if (!host || host === SITE_HOST || host.endsWith(`.${SITE_HOST}`))
    return SITE_HOST
  return host
}

/**
 * The writer's page as Write shows and copies it: `quilltip.me/<handle>`,
 * the address that leads to the page today. The `/@<handle>` form waits
 * until that address leads there too; only this file changes then.
 */
export function writerLinkPrefix(host?: string): string {
  return `${writerLinkHost(host)}/`
}

export function writerLink(handle: string, host?: string): string {
  return `${writerLinkPrefix(host)}${handle}`
}
