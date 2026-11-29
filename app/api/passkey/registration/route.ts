import { NextResponse } from 'next/server'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '@/convex/_generated/api'
import { callerKey, signGate } from '@/convex/lib/passkey/callerGate'
import { callerAddress } from '@/lib/passkey/callerAddress'

// The challenge to create a passkey account, fetched through this site so
// the per-caller limit can count the caller (convex/lib/passkey/callerGate).
// The caller's address is turned into a keyed hash here and goes no further.
// Same-origin only; nothing is stored here.

/** Rejects requests a browser marks as coming from another site. */
function isCrossSite(request: Request): boolean {
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return true
  }
  const origin = request.headers.get('origin')
  if (!origin) return false
  try {
    return new URL(origin).host !== new URL(request.url).host
  } catch {
    return true
  }
}

function codeOf(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data
  if (data && typeof data === 'object' && 'code' in data) {
    return String((data as { code: unknown }).code)
  }
  return 'PASSKEY_FAILED'
}

export async function POST(request: Request) {
  if (isCrossSite(request)) {
    return NextResponse.json(
      { ok: false, code: 'ORIGIN_NOT_ALLOWED' },
      { status: 403 }
    )
  }
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!url) {
    return NextResponse.json({ ok: false, code: 'PASSKEY_UNAVAILABLE' })
  }
  const origin = request.headers.get('origin') ?? new URL(request.url).origin
  const secret = process.env.PASSKEY_GATE_SECRET?.trim()
  const gate = secret
    ? await signGate(
        secret,
        await callerKey(secret, callerAddress(request.headers)),
        Date.now()
      )
    : undefined
  try {
    const begun = await new ConvexHttpClient(url).mutation(
      api.passkeys.beginRegistration,
      gate ? { origin, gate } : { origin }
    )
    return NextResponse.json({ ok: true, begun })
  } catch (error) {
    return NextResponse.json({ ok: false, code: codeOf(error) })
  }
}
