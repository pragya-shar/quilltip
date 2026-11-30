/**
 * Prefetch requests one view of /articles makes, by route and by the segment
 * the request asks for (#732). Next 16 prefetches a route segment by segment,
 * so one prefetch of a route is a request for its tree plus one per segment,
 * each sent once; a key seen twice is the same prefetch made again.
 */
export function prefetchKey(request: {
  url(): string
  headers(): Record<string, string>
}): string | null {
  const headers = request.headers()
  const segment = headers['next-router-segment-prefetch']
  if (headers['next-router-prefetch'] !== '1' && segment === undefined)
    return null
  return `${new URL(request.url()).pathname} ${segment ?? '(whole route)'}`
}
