import { NextResponse } from 'next/server'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '@/convex/_generated/api'
import { callerKey, signGate } from '@/convex/lib/passkey/callerGate'
import { callerAddress, sameOrigin } from '@/lib/passkey/callerAddress'

// The challenge to create a passkey account, fetched through this site so
// the per-caller limit can count the caller (convex/lib/passkey/callerGate).
// The caller's address is turned into a keyed hash here and goes no further.
// Same-origin only; nothing is stored here.

function codeOf(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data
  if (data && typeof data === 'object' && 'code' in data) {
    return String((data as { code: unknown }).code)
  }
  return 'PASSKEY_FAILED'
}

export async function POST(request: Request) {
  const origin = sameOrigin(request)
  if (!origin) {
    return NextResponse.json(
      { ok: false, code: 'ORIGIN_NOT_ALLOWED' },
      { status: 403 }
    )
  }
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!url) {
    return NextResponse.json({ ok: false, code: 'PASSKEY_UNAVAILABLE' })
  }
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
