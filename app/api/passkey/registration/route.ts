import { NextResponse } from 'next/server'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '@/convex/_generated/api'
import { sameOrigin } from '@/lib/passkey/callerAddress'
import { retryOnWriteConflict } from '@/lib/passkey/occRetry'
import { codeOf, gateFor } from '@/lib/passkey/routeGate'

// The challenge to create a passkey account, fetched through this site so
// the per-caller limit can count the caller (lib/passkey/routeGate.ts).
// Same-origin only; nothing is stored here.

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
  const gate = await gateFor(request, 'passkey')
  const client = new ConvexHttpClient(url)
  try {
    const begun = await retryOnWriteConflict(() =>
      client.mutation(
        api.passkeys.beginRegistration,
        gate ? { origin, gate } : { origin }
      )
    )
    return NextResponse.json({ ok: true, begun })
  } catch (error) {
    return NextResponse.json({ ok: false, code: codeOf(error) })
  }
}
