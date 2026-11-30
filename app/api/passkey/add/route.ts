import { NextResponse } from 'next/server'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '@/convex/_generated/api'
import { sameOrigin } from '@/lib/passkey/callerAddress'
import { codeOf, gateFor } from '@/lib/passkey/routeGate'

// The challenge to add a passkey to the signed-in account, fetched through
// this site so the per-caller limit counts it as it counts a registration
// (lib/passkey/routeGate.ts). The page sends its own session token
// (`Authorization: Bearer`); it is passed to the backend for this one call
// and not kept. Same-origin only; nothing is stored here.

export async function POST(request: Request) {
  const origin = sameOrigin(request)
  if (!origin) {
    return NextResponse.json(
      { ok: false, code: 'ORIGIN_NOT_ALLOWED' },
      { status: 403 }
    )
  }
  const token = /^Bearer ([A-Za-z0-9._-]{1,8192})$/.exec(
    request.headers.get('authorization') ?? ''
  )?.[1]
  if (!token) {
    return NextResponse.json({ ok: false, code: 'NOT_SIGNED_IN' })
  }
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!url) {
    return NextResponse.json({ ok: false, code: 'PASSKEY_UNAVAILABLE' })
  }
  const gate = await gateFor(request, 'passkey')
  try {
    const client = new ConvexHttpClient(url)
    client.setAuth(token)
    const begun = await client.mutation(
      api.passkeys.beginAddPasskey,
      gate ? { origin, gate } : { origin }
    )
    return NextResponse.json({ ok: true, begun })
  } catch (error) {
    return NextResponse.json({ ok: false, code: codeOf(error) })
  }
}
