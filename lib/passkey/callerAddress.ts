/**
 * The caller's network address as the hosting platform reports it, for the
 * per-caller passkey limit (`app/api/passkey/registration/route.ts`). The
 * platform's own header comes first: a client can add its own
 * `x-forwarded-for`. The address is only hashed, never stored or sent on.
 */
export function callerAddress(headers: Headers): string {
  const first = (value: string | null) => value?.split(',')[0]?.trim() || null
  return (
    first(headers.get('x-vercel-forwarded-for')) ??
    first(headers.get('x-real-ip')) ??
    first(headers.get('x-forwarded-for')) ??
    'unknown'
  )
}
