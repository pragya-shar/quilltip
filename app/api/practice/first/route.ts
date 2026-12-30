import { ConvexHttpClient } from 'convex/browser'
import { NextResponse } from 'next/server'
import { api } from '@/convex/_generated/api'
import { parseTipFields } from '@/convex/lib/chain/tipArgs'
import { WRONG_ACCOUNT_CODE } from '@/convex/lib/forAccount'
import { sameOrigin } from '@/lib/passkey/callerAddress'
import { gateFor } from '@/lib/passkey/routeGate'

// Match the page's two-minute grant wait (GRANT_ASK_LIMIT_MS). Deployment,
// RPC confirmation and up to 30s of indexing can all run in one ask.
export const maxDuration = 120

/** Production check. The GET has no grant or account inputs. */
export async function GET(request: Request) {
  let agrees = false
  try {
    const url = process.env.NEXT_PUBLIC_CONVEX_URL
    const gate = await gateFor(request, 'practice-check')
    if (url && gate) {
      const client = new ConvexHttpClient(url, { logger: false })
      agrees =
        (await client.query(api.practiceStore.firstGateAgrees, { gate })) ===
        true
    }
  } catch {
    // A timeout or an older backend cannot prove agreement.
  }
  return NextResponse.json(agrees, { headers: { 'Cache-Control': 'no-store' } })
}

/** A new first gift needs the site's proof of the connection. A replay
 * can still recover a grant if this request has no trusted address.
 * Convex decides which it is in the reservation transaction. */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response(null, { status: 403 })
  const token = /^Bearer ([A-Za-z0-9._-]{1,8192})$/.exec(
    request.headers.get('authorization') ?? ''
  )?.[1]
  if (!token) return new Response(null, { status: 401 })
  const body = await request.json().catch(() => null)
  if (
    !body ||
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
    const tip = parseTipFields(body.tip)
    const grant = await client.action(api.practice.grantFirst, {
      devicePublicKey: body.devicePublicKey,
      extractable: body.extractable,
      forAccount: body.forAccount,
      ...(tip ? { tip } : {}),
      ...(gate ? { gate } : {}),
    })
    // A device may have lost the reply to its signature. Preserve the
    // server's hold result so it follows that press without signing again.
    const hold = 'hold' in grant ? grant.hold : undefined
    // What became of the tip, for a page that named its press: it was sent
    // before, or why it was not prepared.
    const { accepted, tipRefused } = grant
    return NextResponse.json({
      status: 'success',
      value: {
        prepared: grant.prepared,
        ...(hold === 'waiting' || hold === 'accepted' || hold === 'failed'
          ? { hold }
          : {}),
        ...(accepted ? { accepted } : {}),
        ...(tipRefused ? { tipRefused } : {}),
      },
    })
  } catch (error) {
    // Do not send back messages, arguments, or transport failures as
    // definitive refusals. A lost reply must recover with the same key.
    const data = (
      error as {
        data?: { code?: unknown; resetAt?: unknown; savesTips?: unknown }
      } | null
    )?.data
    const code = data?.code
    if (typeof code !== 'string' || !/^[A-Z_]{1,64}$/.test(code)) {
      return new Response(null, { status: 502 })
    }
    const resetAt = data?.resetAt
    return NextResponse.json({
      status: 'error',
      errorData: {
        code,
        ...(code === 'PRACTICE_CONNECTION_LIMIT' &&
        Number.isSafeInteger(resetAt)
          ? { resetAt }
          : {}),
        ...(data?.savesTips === true ? { savesTips: true } : {}),
      },
    })
  }
}
