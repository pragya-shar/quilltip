import { SITE_HOST } from '@/lib/profile/profileUrl'

/**
 * The writer's page as Write shows and copies it: `quilltip.me/<handle>`,
 * the address that leads to the page today. The `/@<handle>` form waits
 * until that address leads there too; only this file changes then.
 */
export const WRITER_LINK_PREFIX = `${SITE_HOST}/`

export function writerLink(handle: string): string {
  return `${WRITER_LINK_PREFIX}${handle}`
}
