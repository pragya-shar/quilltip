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
// POST { handle } answers 200 { status: 'available' | 'taken' | 'invalid' },
// or { code } when there is no answer:
//   403 ORIGIN_NOT_ALLOWED   not this site's own page
//   400 BAD_REQUEST          not one handle, or a body over MAX_BODY
//   200 RATE_LIMITED         this caller's window is full
//   200 CHECK_UNAVAILABLE    no backend, no valid caller key, or a fault
// No answer is cached.

/** Longer than any handle; a longer body is refused before it is read. */
const MAX_BODY = 512

const NO_STORE = { 'Cache-Control': 'no-store' }
const answer = (body: Record<string, string>, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE })

function codeOf(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data
  if (data && typeof data === 'object' && 'code' in data) {
    const code = String((data as { code: unknown }).code)
    if (code === 'RATE_LIMITED') return code
  }
  return 'CHECK_UNAVAILABLE'
}

/** The body as text, or null past MAX_BODY bytes (read no further). */
async function boundedText(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (!Number.isFinite(declared) || declared > MAX_BODY) return null
  const reader = request.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function handleFrom(request: Request): Promise<string | null> {
  try {
    const text = await boundedText(request)
    if (text === null) return null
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
    return answer({ code: 'ORIGIN_NOT_ALLOWED' }, 403)
  }
  const handle = await handleFrom(request)
  if (handle === null) {
    return answer({ code: 'BAD_REQUEST' }, 400)
  }
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!url) return answer({ code: 'CHECK_UNAVAILABLE' })
  const secret = process.env.PASSKEY_GATE_SECRET?.trim()
  const gate = secret
    ? await signGate(
        secret,
        await callerKey(secret, callerAddress(request.headers)),
        Date.now()
      )
    : undefined
  try {
    const result = await new ConvexHttpClient(url).mutation(
      api.handles.checkHandleSignedOut,
      gate ? { handle, gate } : { handle }
    )
    return answer({ status: result.status })
  } catch (error) {
    return answer({ code: codeOf(error) })
  }
}
