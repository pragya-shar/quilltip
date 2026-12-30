import { ConvexHttpClient } from 'convex/browser'
import { NextResponse } from 'next/server'
import { api } from '@/convex/_generated/api'
import { parseTipFields } from '@/convex/lib/chain/tipArgs'
import { WRONG_ACCOUNT_CODE } from '@/convex/lib/forAccount'
import { sameOrigin } from '@/lib/passkey/callerAddress'
import { gateFor } from '@/lib/passkey/routeGate'

/**
 * Fixes a first tip to be saved (`savedTips.save`), with the site's proof of
 * the connection: the backend counts saves per connection and day. The proof
 * is the first gift's own, so it says nothing more about the caller. The page
 * signs what comes back and sends the signature to the backend itself.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response(null, { status: 403 })
  const token = /^Bearer ([A-Za-z0-9._-]{1,8192})$/.exec(
    request.headers.get('authorization') ?? ''
  )?.[1]
  if (!token) return new Response(null, { status: 401 })
  const body = await request.json().catch(() => null)
  const tip = parseTipFields(body?.tip)
  if (
    !tip ||
    typeof body.devicePublicKey !== 'string' ||
    typeof body.extractable !== 'boolean' ||
    !['string', 'undefined'].includes(typeof body.forAccount) ||
    Object.keys(body).some(
      (k) =>
        !['devicePublicKey', 'extractable', 'tip', 'forAccount'].includes(k)
    )
  )
    return new Response(null, { status: 400 })
  // A page from before this rule names no account: refused here as the
  // backend refuses it, so it says so and stops.
  if (body.forAccount === undefined)
    return NextResponse.json({
      status: 'error',
      errorData: { code: WRONG_ACCOUNT_CODE },
    })

  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!url) return new Response(null, { status: 503 })
  try {
    const gate = await gateFor(request, 'practice-first')
    const client = new ConvexHttpClient(url, { logger: false })
    client.setAuth(token)
    const value = await client.mutation(api.savedTips.save, {
      ...tip,
      devicePublicKey: body.devicePublicKey,
      extractable: body.extractable,
      forAccount: body.forAccount,
      ...(gate ? { gate } : {}),
    })
    return NextResponse.json({ status: 'success', value })
  } catch (error) {
    // Only a refusal's code goes back, never its message, and the number that
    // the next id begins with. Anything else is no answer: the page asks again
    // with the same request id.
    const data = (
      error as { data?: { code?: unknown; tipRevision?: unknown } } | null
    )?.data
    const code = data?.code
    if (typeof code !== 'string' || !/^[A-Z_]{1,64}$/.test(code)) {
      return new Response(null, { status: 502 })
    }
    const tipRevision = data?.tipRevision
    return NextResponse.json({
      status: 'error',
      errorData: {
        code,
        ...(typeof tipRevision === 'string' &&
        /^[0-9a-z]{16}:[0-9a-z]{1,16}$/.test(tipRevision)
          ? { tipRevision }
          : {}),
      },
    })
  }
}
