import { unstable_cache } from 'next/cache'
import { api } from '@/convex/_generated/api'
import { windowOf } from '@/convex/lib/todayOpening'
import { publicQuery } from '@/lib/seo/publicQuery'
import {
  PUBLIC_READ_FILL_MS,
  READ_LIMIT_MS,
  withinReadLimit,
} from '@/shell/public/boundedRead'
import type { TodayData, TodayResult } from './types'

const MINUTE_MS = 60_000

/**
 * The time Today is asked for: the last moment of the hour, not this minute.
 * `opening` uses it for the hour, and to leave out articles published later,
 * of which there are none, so the answer is the same. Asked for a new time
 * each minute, the backend would read every article again each minute; for one
 * time an hour it keeps its answer until something that it read changes.
 */
const askedFor = (now: number) => windowOf(now).endsAt - 1

/**
 * Seconds the answer for a reader with no skip list may be reused. The
 * opening changes once per UTC hour; this short reuse bounds how long an
 * unpublished article can stay on Today (60 s) and spares the backend a
 * call on most requests. This copy is kept by the minute, although the
 * question is the same for the whole hour (`askedFor`): kept by the hour, a
 * copy whose 60 s are over would be shown once more to the next visitor,
 * however long after. So an article published in the hour shows within a
 * minute when the list has room (or opens Today when nothing older exists),
 * and joins the hour's order at the next UTC hour; a hidden one is gone as
 * soon. Only answers are stored, so "unreachable" is never cached. The
 * page stops waiting at the read limit, but the cached read may still finish
 * and fill the cache for the next visitors, up to `PUBLIC_READ_FILL_MS`, when
 * its request is aborted (`publicQuery`).
 */
const REUSE_SECONDS = 60

/** Keyed by the minute only: one entry per minute, whoever asks. */
const cachedOpening = unstable_cache(
  async (minute: number): Promise<TodayResult> =>
    publicQuery(PUBLIC_READ_FILL_MS, api.today.opening, {
      at: askedFor(minute * MINUTE_MS),
    }),
  ['today-opening-v3'],
  { revalidate: REUSE_SECONDS }
)

/**
 * Today's opening for this moment, within the public read limit (1.5 s).
 * Without a skip list the answer comes from the cache above; with one (a
 * returning reader, already validated by `skipList`) the read goes to the
 * backend directly, so no cookie value can create cache entries. Worst case
 * for the first byte of `/`: the limit (1.5 s) plus the render; the proxy's
 * route check does not run for `/`.
 */
export async function readToday(
  now: number,
  skip: readonly string[]
): Promise<TodayData> {
  const minute = Math.floor(now / MINUTE_MS)
  try {
    // With a skip list the answer is for this request only: a late one is
    // of no use, so the read is aborted at the limit itself.
    const result =
      skip.length === 0
        ? await withinReadLimit(cachedOpening(minute))
        : await publicQuery(READ_LIMIT_MS, api.today.opening, {
            at: askedFor(now),
            exclude: [...skip],
          })
    return { status: 'ready', result }
  } catch (error) {
    console.error('Today opening read failed', error)
    return { status: 'unreachable' }
  }
}
