import { cache } from 'react'
import { api } from '@/convex/_generated/api'
import { publicQuery } from '@/lib/seo/publicQuery'
import { READ_LIMIT_MS } from '@/shell/public/boundedRead'
import { isShareCode, type ResolvedShare } from './landing'

/** What the `/p/<code>` page's share read answers. */
export type ShareRead =
  | { kind: 'found'; resolved: NonNullable<ResolvedShare> }
  /** Unknown code, removed article, cleared row: alike, a real 404. */
  | { kind: 'missing' }
  /** The backend did not answer in time, or failed: never "not found". */
  | { kind: 'unreachable' }

/**
 * Reads a share once per request, for the page and its metadata, within
 * the public read limit. A segment that cannot be a code is missing with
 * no read. Nothing is cached across requests: a line that changed must
 * not be shown again.
 */
export const readShare = cache(
  async (code: string, limitMs: number = READ_LIMIT_MS): Promise<ShareRead> => {
    if (!isShareCode(code)) return { kind: 'missing' }
    try {
      const resolved = await publicQuery(limitMs, api.shares.resolve, { code })
      return resolved ? { kind: 'found', resolved } : { kind: 'missing' }
    } catch {
      return { kind: 'unreachable' }
    }
  }
)
