/**
 * Whether a link is free, for a person who has not signed up yet, through
 * the site's route (app/api/handles/check/route.ts). Any answer that is
 * not a status (rate limited, unavailable, a fault, no network, too slow)
 * is `unchecked`: the account checks the link at publish instead.
 */
export type SignedOutHandleStatus =
  | 'available'
  | 'taken'
  | 'invalid'
  | 'unchecked'

export const SIGNED_OUT_CHECK_PATH = '/api/handles/check'

export async function checkHandleSignedOut(
  handle: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<SignedOutHandleStatus> {
  try {
    const response = await fetcher(SIGNED_OUT_CHECK_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle }),
      signal,
      cache: 'no-store',
    })
    if (!response.ok) return 'unchecked'
    const body = (await response.json()) as { status?: unknown } | null
    const status = body?.status
    return status === 'available' || status === 'taken' || status === 'invalid'
      ? status
      : 'unchecked'
  } catch {
    return 'unchecked'
  }
}
