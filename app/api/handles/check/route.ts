import { NextResponse } from 'next/server'
import { ConvexHttpClient } from 'convex/browser'
import { api } from '@/convex/_generated/api'
import { callerKey, signGate } from '@/convex/lib/passkey/callerGate'
import { callerAddress, sameOrigin } from '@/lib/passkey/callerAddress'

// Whether a link is free, before sign-up (convex/handles.ts
// checkHandleSignedOut), fetched through this site so the per-caller limit
// can count the caller. The caller's address is turned into a keyed hash
// here and goes no further. Same-origin only; nothing is stored here.
//
// POST { handle } answers { status: 'available' | 'taken' | 'invalid' }, or
// { code } when there is no answer: RATE_LIMITED, CHECK_UNAVAILABLE.

/** Longer than any handle; a longer body is not read. */
const MAX_BODY = 512

function codeOf(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data
  if (data && typeof data === 'object' && 'code' in data) {
    const code = String((data as { code: unknown }).code)
    if (code === 'RATE_LIMITED') return code
  }
  return 'CHECK_UNAVAILABLE'
}

async function handleFrom(request: Request): Promise<string | null> {
  try {
    const text = await request.text()
    if (text.length > MAX_BODY) return null
    const body = JSON.parse(text) as unknown
    const handle =
      body && typeof body === 'object'
        ? (body as { handle?: unknown }).handle
        : undefined
    return typeof handle === 'string' ? handle : null
  } catch {
    return null
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) {
    return NextResponse.json({ code: 'ORIGIN_NOT_ALLOWED' }, { status: 403 })
  }
  const handle = await handleFrom(request)
  if (handle === null) {
    return NextResponse.json({ code: 'BAD_REQUEST' }, { status: 400 })
  }
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!url) return NextResponse.json({ code: 'CHECK_UNAVAILABLE' })
  const secret = process.env.PASSKEY_GATE_SECRET?.trim()
  const gate = secret
    ? await signGate(
        secret,
        await callerKey(secret, callerAddress(request.headers)),
        Date.now()
      )
    : undefined
  try {
    const answer = await new ConvexHttpClient(url).mutation(
      api.handles.checkHandleSignedOut,
      gate ? { handle, gate } : { handle }
    )
    return NextResponse.json({ status: answer.status })
  } catch (error) {
    return NextResponse.json({ code: codeOf(error) })
  }
}
