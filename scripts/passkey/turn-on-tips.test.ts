/**
 * Turning tips on with a writer's passkey (lib/passkey/turnOnTips.ts):
 * - ready only while a verified request is held for exactly the article
 *   version on screen; a change or the request's time running out leaves
 *   ready and checks again;
 * - the page's own content hash and reference decide; any other values say
 *   the article changed and open no prompt;
 * - the press opens the system sheet at once and signs, byte for byte, the
 *   entry verified and held;
 * - a press while checking opens nothing and the state says checking;
 * - "on" only from the network's confirmation.
 * A real P-256 key stands in for the authenticator.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Address, Networks, StrKey, xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import {
  CONFIRM_WITHIN_MS,
  HOLD_MARGIN_MS,
  createTurnOnTips,
  type PreparedRegistration,
  type TipsArticle,
  type TurnOnTipsOptions,
  type TurnOnTipsServer,
  type TurnOnTipsState,
} from '../../lib/passkey/turnOnTips'
import { MIN_REQUEST_TIME_MS } from '../../lib/passkey/approve'
import { contractFn } from '../../convex/lib/sponsor/policy'
import {
  arweaveIdHex,
  articleContentHashHex,
  articleRefHex,
} from '../../convex/lib/chain/ids'

const c = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
const CORE = c(31)
const WRITER = c(7)
const VERIFIER = c(30)
const NONCE = BigInt(91)
const SEQ = 5_000_000
const EXPIRY = SEQ + 100
const CRED = Buffer.alloc(16, 5)
const ARWEAVE_TX = 'A'.repeat(42) + 'E'

const chain = {
  networkPassphrase: Networks.TESTNET,
  tabContractId: c(21),
  tokenContractId: c(22),
  coreContractId: CORE,
  verifierContractId: VERIFIER,
}

const published: TipsArticle = {
  id: 'k57article000000000000000000000',
  authorId: 'k57writer0000000000000000000000',
  title: 'On small tips',
  content: {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'One line.' }] },
    ],
  },
  contentVersion: 1,
}

const bytes = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'))

async function own(a: TipsArticle) {
  return {
    articleRef: await articleRefHex(a.id),
    contentHash: await articleContentHashHex({
      articleId: a.id,
      authorId: a.authorId,
      title: a.title,
      content: a.content,
      contentVersion: a.contentVersion,
    }),
    arweaveId: arweaveIdHex(a.arweaveTxId),
  }
}

/** The entry a server builds; `o` makes it hostile. */
type Hostile = {
  contract?: string
  fn?: string
  author?: string
  signer?: string
  subs?: xdr.SorobanAuthorizedInvocation[]
}

function entryB64(
  v: {
    articleRef: string
    contentHash: string
    arweaveId: string | null
  },
  o: Hostile = {}
): string {
  const root = new xdr.SorobanAuthorizedInvocation({
    function: contractFn(o.contract ?? CORE, o.fn ?? 'register_article', [
      new Address(o.author ?? WRITER).toScVal(),
      bytes(v.articleRef),
      bytes(v.contentHash),
      v.arweaveId === null ? xdr.ScVal.scvVoid() : bytes(v.arweaveId),
      xdr.ScVal.scvVec([]),
    ]),
    subInvocations: o.subs ?? [],
  } as never)
  const C = xdr.SorobanCredentials as unknown as Record<
    string,
    (c: unknown) => xdr.SorobanCredentials
  >
  return new xdr.SorobanAuthorizationEntry({
    credentials: C.sorobanCredentialsAddressV2!(
      new xdr.SorobanAddressCredentials({
        address: new Address(o.signer ?? WRITER).toScAddress(),
        nonce: NONCE,
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      } as never)
    ),
    rootInvocation: root,
  } as never).toXDR('base64')
}

/** The entry's root invocation as hex. */
const root = (e: xdr.SorobanAuthorizationEntry) => e.rootInvocation.toXDR('hex')

/** r ‖ s as DER, the form an authenticator returns. */
function der(raw: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let v = b
    while (v.length > 1 && v[0] === 0 && !(v[1]! & 0x80)) v = v.subarray(1)
    if (v[0]! & 0x80) v = Buffer.concat([Buffer.from([0]), v])
    return Buffer.concat([Buffer.from([0x02, v.length]), v])
  }
  const body = Buffer.concat([int(raw.subarray(0, 32)), int(raw.subarray(32))])
  return new Uint8Array(Buffer.concat([Buffer.from([0x30, body.length]), body]))
}

async function authenticator() {
  const keys = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  )) as CryptoKeyPair
  const publicKey = Buffer.from(
    await crypto.subtle.exportKey('raw', keys.publicKey)
  ).toString('hex')
  let answer: 'sign' | 'cancel' | 'wrong-id' = 'sign'
  const get = vi.fn(async (options: CredentialRequestOptions) => {
    if (answer === 'cancel') {
      throw Object.assign(new Error('cancelled'), { name: 'NotAllowedError' })
    }
    const challenge = Buffer.from(
      options.publicKey!.challenge as Uint8Array
    ).toString('base64url')
    const authData = Buffer.concat([
      Buffer.alloc(32, 1),
      Buffer.from([5]),
      Buffer.alloc(4),
    ])
    const clientData = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge,
        origin: 'http://localhost',
      })
    )
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', clientData)
    )
    const raw = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        keys.privateKey,
        Buffer.concat([authData, digest])
      )
    )
    const ab = (b: Uint8Array) =>
      b.buffer.slice(b.byteOffset, b.byteOffset + b.length)
    return {
      type: 'public-key',
      id: CRED.toString('base64url'),
      rawId: ab(answer === 'wrong-id' ? Buffer.alloc(CRED.length, 6) : CRED),
      response: {
        authenticatorData: ab(authData),
        clientDataJSON: ab(clientData),
        signature: ab(der(raw)),
      },
    } as unknown as Credential
  })
  return {
    publicKey,
    get,
    cancelNext: () => {
      answer = 'cancel'
    },
    wrongId: () => {
      answer = 'wrong-id'
    },
    signNext: () => {
      answer = 'sign'
    },
  }
}

type World = Awaited<ReturnType<typeof world>>

async function world(over: Partial<TurnOnTipsOptions> = {}) {
  let t = 1_800_000_000_000
  let reading: { sequence: number; readAt: number } | null = {
    sequence: SEQ,
    readAt: t,
  }
  const a = await authenticator()
  const states: TurnOnTipsState[] = []
  /** What the server builds the next registration from; the page's own by default. */
  let forge:
    | ((v: Awaited<ReturnType<typeof own>>) => Partial<PreparedRegistration> & {
        entryValues?: Awaited<ReturnType<typeof own>>
      })
    | null = null
  let maxTimeFromNow = 300
  let requests = 0
  const prepared: PreparedRegistration[] = []
  const prepare = vi.fn(
    async (input: Parameters<TurnOnTipsServer['prepare']>[0]) => {
      const v = {
        articleRef: await articleRefHex(input.articleId),
        contentHash: input.contentHash,
        arweaveId: input.arweaveId,
      }
      const f = forge?.(v) ?? {}
      const p: PreparedRegistration = {
        requestId: `r${++requests}`,
        articleId: input.articleId,
        contentVersion: input.contentVersion,
        ...v,
        clock: { sequence: SEQ, closedAt: 0 },
        maxTime: Math.floor(t / 1000) + maxTimeFromNow,
        entry: {
          b64: entryB64(f.entryValues ?? v),
          contexts: 1,
          expiration: EXPIRY,
        },
        ...f,
      }
      delete (p as { entryValues?: unknown }).entryValues
      prepared.push(p)
      return p
    }
  )
  const submit = vi.fn(
    async (_: { requestId: string; signedEntry: string }) => {}
  )
  const server: TurnOnTipsServer = { prepare, submit }
  const tips = createTurnOnTips({
    account: {
      address: WRITER,
      credentialId: CRED.toString('base64url'),
      publicKey: a.publicKey,
    },
    chain,
    server,
    ledger: () => reading,
    onChange: (s) => states.push(s),
    credentials: { get: a.get } as unknown as CredentialsContainer,
    now: () => t,
    log: () => {},
    ...over,
  })
  return {
    tips,
    a,
    prepare,
    submit,
    server,
    states,
    prepared,
    setNow: (ms: number) => {
      t = ms
    },
    now: () => t,
    setReading: (r: typeof reading) => {
      reading = r
    },
    forge: (f: typeof forge) => {
      forge = f
    },
    maxTimeFromNow: (s: number) => {
      maxTimeFromNow = s
    },
  }
}

/** One turn of the event loop, through no timer. */
function macrotask(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel()
    ch.port1.onmessage = () => {
      ch.port1.close()
      resolve()
    }
    ch.port2.postMessage(0)
  })
}

/** The block shows the article and the writer presses Turn on tips. */
function start(w: World, a: TipsArticle = published) {
  w.tips.show(a)
  w.tips.retry()
}

async function reach(w: World, state: TurnOnTipsState) {
  await vi.waitFor(() => expect(w.tips.state()).toBe(state), {
    timeout: 3_000,
    interval: 5,
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('turning tips on with a passkey', () => {
  it('asks for nothing when an article is shown; the press asks once', async () => {
    const w = await world()
    w.tips.show(published)
    expect(w.tips.state()).toBe('idle')
    // A later version, and the same one again, before any press: nothing.
    w.tips.show({ ...published, contentVersion: 2 })
    w.tips.show({ ...published, contentVersion: 2 })
    expect(w.tips.state()).toBe('idle')
    w.tips.run()
    await new Promise((r) => setTimeout(r, 20))
    expect(w.prepare).not.toHaveBeenCalled()
    expect(w.a.get).not.toHaveBeenCalled()
    w.tips.retry()
    expect(w.tips.state()).toBe('checking')
    await reach(w, 'ready')
    expect(w.prepare).toHaveBeenCalledTimes(1)
    expect(w.prepare.mock.calls[0]![0].contentVersion).toBe(2)
  })

  it('closes an open passkey sheet when the flow is dropped, and sends nothing', async () => {
    const w = await world()
    let signal: AbortSignal | undefined
    w.a.get.mockImplementationOnce(
      (options: CredentialRequestOptions) =>
        new Promise<Credential>((_, reject) => {
          signal = options.signal ?? undefined
          signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          )
        })
    )
    start(w)
    await reach(w, 'ready')
    w.tips.run()
    expect(w.tips.state()).toBe('approving')
    expect(signal?.aborted).toBe(false)
    w.tips.dispose()
    expect(signal?.aborted).toBe(true)
    await new Promise((r) => setTimeout(r, 20))
    expect(w.submit).not.toHaveBeenCalled()
  })

  it('cancel closes a sheet nobody answered and keeps the request for one more press', async () => {
    const w = await world()
    w.a.get.mockImplementationOnce(
      (options: CredentialRequestOptions) =>
        new Promise<Credential>((_, reject) => {
          options.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          )
        })
    )
    start(w)
    await reach(w, 'ready')
    // Nothing is open yet: nothing to cancel.
    w.tips.cancel()
    expect(w.tips.state()).toBe('ready')
    w.tips.run()
    expect(w.tips.state()).toBe('approving')
    w.tips.cancel()
    await reach(w, 'ready')
    expect(w.submit).not.toHaveBeenCalled()
    w.tips.run()
    await vi.waitFor(() => expect(w.submit).toHaveBeenCalledTimes(1))
    expect(w.prepare).toHaveBeenCalledTimes(1)
  })

  it('holds a request built on the page’s own hash, and the press signs exactly it', async () => {
    const w = await world()
    start(w)
    expect(w.tips.state()).toBe('checking')
    await reach(w, 'ready')
    const mine = await own(published)
    expect(w.prepare).toHaveBeenCalledTimes(1)
    expect(w.prepare.mock.calls[0]![0]).toEqual({
      articleId: published.id,
      contentVersion: 1,
      contentHash: mine.contentHash,
      arweaveId: null,
    })
    const held = w.prepared[0]!.entry.b64

    w.tips.run()
    // The sheet opened inside the press, before anything was awaited.
    expect(w.a.get).toHaveBeenCalledTimes(1)
    expect(w.tips.state()).toBe('approving')
    expect(w.prepare).toHaveBeenCalledTimes(1)
    await reach(w, 'confirming')

    const sent = w.submit.mock.calls[0]![0]
    expect(sent.requestId).toBe('r1')
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(
      sent.signedEntry,
      'base64'
    )
    const asked = xdr.SorobanAuthorizationEntry.fromXDR(held, 'base64')
    expect(root(signed)).toBe(root(asked))
    const creds = signed.credentials as unknown as {
      type: string
      value: {
        nonce: unknown
        signatureExpirationLedger: unknown
        signature: xdr.ScVal
      }
    }
    expect(creds.type).toBe('sorobanCredentialsAddressV2')
    expect(String(creds.value.nonce)).toBe(String(NONCE))
    expect(Number(creds.value.signatureExpirationLedger)).toBe(EXPIRY)
    expect(creds.value.signature.toXDR('hex')).not.toBe(
      xdr.ScVal.scvVoid().toXDR('hex')
    )

    w.tips.confirmed()
    expect(w.tips.state()).toBe('on')
  })

  it('signs the held bytes even when the server’s answer object changes after the check', async () => {
    const w = await world()
    start(w)
    await reach(w, 'ready')
    const verified = w.prepared[0]!.entry.b64
    const other = await own({ ...published, title: 'Another title' })
    // A hostile answer changes its own object after the page checked it.
    w.prepared[0]!.entry.b64 = entryB64(other)
    w.prepared[0]!.contentHash = other.contentHash
    w.tips.run()
    await reach(w, 'confirming')
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(
      w.submit.mock.calls[0]![0].signedEntry,
      'base64'
    )
    expect(root(signed)).toBe(
      root(xdr.SorobanAuthorizationEntry.fromXDR(verified, 'base64'))
    )
  })

  it('says the article changed, and opens nothing, when the server built on another hash', async () => {
    const w = await world()
    const stale = await own({ ...published, title: 'An older title' })
    w.forge(() => ({ contentHash: stale.contentHash, entryValues: stale }))
    start(w)
    await reach(w, 'changed')
    w.tips.run()
    expect(w.a.get).not.toHaveBeenCalled()
  })

  it('after a change, Try again checks the article on screen again, with no reload', async () => {
    const w = await world()
    const stale = await own({ ...published, title: 'An older title' })
    w.forge(() => ({ contentHash: stale.contentHash, entryValues: stale }))
    start(w)
    await reach(w, 'changed')
    w.forge(null)
    w.tips.retry()
    await reach(w, 'ready')
    expect(w.prepare).toHaveBeenCalledTimes(2)
    expect(w.a.get).not.toHaveBeenCalled()
  })

  it('says the article changed when the entry carries other values than its answer', async () => {
    const w = await world()
    const stale = await own({ ...published, title: 'An older title' })
    // The answer repeats the page's hash; the entry to sign carries another.
    w.forge(() => ({ entryValues: stale }))
    start(w)
    await reach(w, 'changed')
    w.tips.run()
    expect(w.a.get).not.toHaveBeenCalled()
  })

  it('refuses an Arweave id the page does not show', async () => {
    const w = await world()
    w.forge((v) => {
      const arweaveId = arweaveIdHex(ARWEAVE_TX)
      return { arweaveId, entryValues: { ...v, arweaveId } }
    })
    start(w)
    await reach(w, 'changed')
    expect(w.a.get).not.toHaveBeenCalled()
  })

  it('accepts the Arweave id of the article the page shows', async () => {
    const w = await world()
    start(w, { ...published, arweaveTxId: ARWEAVE_TX })
    await reach(w, 'ready')
    expect(w.prepare.mock.calls[0]![0].arweaveId).toBe(arweaveIdHex(ARWEAVE_TX))
  })

  it('opens nothing for a press while it checks, and says it is checking', async () => {
    const w = await world()
    start(w)
    w.tips.run()
    expect(w.tips.state()).toBe('checking')
    expect(w.a.get).not.toHaveBeenCalled()
    await reach(w, 'ready')
  })

  it('leaves ready when another version is shown, and prepares it only on a press', async () => {
    const w = await world()
    start(w)
    await reach(w, 'ready')
    const next = {
      ...published,
      contentVersion: 2,
      title: 'On small tips, again',
    }
    w.tips.show(next)
    expect(w.tips.state()).toBe('changed')
    w.tips.run()
    expect(w.a.get).not.toHaveBeenCalled()
    await new Promise((r) => setTimeout(r, 20))
    // No prepare on a render.
    expect(w.prepare).toHaveBeenCalledTimes(1)
    w.tips.retry()
    await reach(w, 'ready')
    expect(w.prepare).toHaveBeenCalledTimes(2)
    expect(w.prepare.mock.calls[1]![0].contentVersion).toBe(2)
    expect(w.prepare.mock.calls[1]![0].contentHash).toBe(
      (await own(next)).contentHash
    )
  })

  it('does not check again for the same version shown twice', async () => {
    const w = await world()
    start(w)
    await reach(w, 'ready')
    w.tips.show({ ...published })
    expect(w.tips.state()).toBe('ready')
    expect(w.prepare).toHaveBeenCalledTimes(1)
  })

  it('leaves ready before the request runs out of time, and prepares a new one only on a press', async () => {
    const w = await world()
    // Held for 60 ms past the margins.
    w.maxTimeFromNow(
      Math.ceil((MIN_REQUEST_TIME_MS + HOLD_MARGIN_MS) / 1000) + 1
    )
    const t0 = w.now()
    w.setNow(t0 + 1_000 - 60)
    start(w)
    await reach(w, 'ready')
    w.maxTimeFromNow(300)
    await reach(w, 'expired')
    // No prepare on a timer.
    await new Promise((r) => setTimeout(r, 200))
    expect(w.prepare).toHaveBeenCalledTimes(1)
    w.tips.run()
    expect(w.a.get).not.toHaveBeenCalled()
    w.tips.retry()
    await reach(w, 'ready')
    expect(w.prepare).toHaveBeenCalledTimes(2)
  })

  it('never holds a request already too close to its end, and asks for no other', async () => {
    const w = await world()
    w.maxTimeFromNow(Math.floor((MIN_REQUEST_TIME_MS + HOLD_MARGIN_MS) / 1000))
    start(w)
    await reach(w, 'expired')
    await new Promise((r) => setTimeout(r, 50))
    expect(w.prepare).toHaveBeenCalledTimes(1)
    expect(w.a.get).not.toHaveBeenCalled()
  })

  it('waits for the page’s own ledger reading before it is ready', async () => {
    const w = await world()
    w.setReading(null)
    start(w)
    await new Promise((r) => setTimeout(r, 50))
    expect(w.tips.state()).toBe('checking')
    w.setReading({ sequence: SEQ, readAt: w.now() })
    await reach(w, 'ready')
  })

  it('refuses a server clock far ahead of the page’s reading', async () => {
    const w = await world()
    w.forge(() => ({ clock: { sequence: SEQ + 13, closedAt: 0 } }))
    start(w)
    await reach(w, 'refused')
    expect(w.a.get).not.toHaveBeenCalled()
  })

  it('prepares again, with no prompt, when the reading went stale before the press', async () => {
    const w = await world()
    start(w)
    await reach(w, 'ready')
    w.setReading({ sequence: SEQ, readAt: w.now() - 30_001 })
    w.tips.run()
    expect(w.a.get).not.toHaveBeenCalled()
    await reach(w, 'checking')
    w.setReading({ sequence: SEQ, readAt: w.now() })
    await reach(w, 'ready')
    expect(w.prepare).toHaveBeenCalledTimes(2)
  })

  it('submits nothing for a wrong raw ID and accepts an explicit retry', async () => {
    const w = await world()
    w.a.wrongId()
    start(w)
    await reach(w, 'ready')
    w.tips.run()
    await reach(w, 'refused')
    expect(w.submit).not.toHaveBeenCalled()
    w.a.signNext()
    w.tips.retry()
    await reach(w, 'ready')
    w.tips.run()
    await vi.waitFor(() => expect(w.submit).toHaveBeenCalledTimes(1))
    expect(w.a.get).toHaveBeenCalledTimes(2)
  })

  it('a prompt opened by the writer’s own press and closed: held again, and one press opens it, with no new request', async () => {
    const w = await world()
    w.a.cancelNext()
    start(w)
    await reach(w, 'ready')
    w.tips.run()
    expect(w.a.get).toHaveBeenCalledTimes(1)
    await vi.waitFor(() =>
      expect(w.states.slice(-2)).toEqual(['approving', 'ready'])
    )
    expect(w.submit).not.toHaveBeenCalled()
    w.a.signNext()
    w.tips.run()
    await vi.waitFor(() => expect(w.submit).toHaveBeenCalledTimes(1))
    expect(w.a.get).toHaveBeenCalledTimes(2)
    expect(w.prepare).toHaveBeenCalledTimes(1)
    expect(w.submit.mock.calls[0]?.[0].requestId).toBe(w.prepared[0]?.requestId)
  })

  it('one press, one prompt: closed when it opened by itself, and again from the writer’s press, it is held each time', async () => {
    const w = await world({ canPrompt: () => true })
    w.a.cancelNext()
    // The first press prepares and opens the sheet in the same action.
    start(w)
    await vi.waitFor(() => expect(w.a.get).toHaveBeenCalledTimes(1))
    expect(w.prepare).toHaveBeenCalledTimes(1)
    // The opened sheet was closed: held again, nothing sent.
    await reach(w, 'ready')
    expect(w.submit).not.toHaveBeenCalled()
    // The writer's own press after that: closed again, held again.
    w.tips.run()
    await vi.waitFor(() => expect(w.a.get).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(w.states.slice(-2)).toEqual(['approving', 'ready'])
    )
    expect(w.states).not.toContain('refused')
    // One press: the same request, signed and sent.
    w.a.signNext()
    w.tips.run()
    await vi.waitFor(() => expect(w.submit).toHaveBeenCalledTimes(1))
    expect(w.a.get).toHaveBeenCalledTimes(3)
    expect(w.prepare).toHaveBeenCalledTimes(1)
    expect(w.submit.mock.calls[0]?.[0].requestId).toBe(w.prepared[0]?.requestId)
  })

  it('a prompt closed after the request ran out of time: refused, and Try again prepares again', async () => {
    const w = await world()
    w.a.cancelNext()
    start(w)
    await reach(w, 'ready')
    // The prompt stays open past the request's time bound, then closes.
    w.a.get.mockImplementationOnce(async () => {
      w.setNow(w.now() + 10 * 60_000)
      throw Object.assign(new Error('cancelled'), { name: 'NotAllowedError' })
    })
    w.tips.run()
    await reach(w, 'refused')
    expect(w.submit).not.toHaveBeenCalled()
    w.setReading({ sequence: SEQ, readAt: w.now() })
    w.a.signNext()
    w.tips.retry()
    await reach(w, 'ready')
    expect(w.prepare).toHaveBeenCalledTimes(2)
  })

  it('holds the request for a second press when the browser no longer counts the first', async () => {
    const w = await world({ canPrompt: () => false })
    start(w)
    await reach(w, 'ready')
    expect(w.a.get).not.toHaveBeenCalled()
    w.tips.run()
    await vi.waitFor(() => expect(w.submit).toHaveBeenCalledTimes(1))
  })

  it('a show between the press and the answer opens no sheet', async () => {
    const w = await world({ canPrompt: () => true })
    w.tips.show(published)
    w.tips.retry()
    // The same version again: no new check, and the press still counts.
    w.tips.show({ ...published })
    await vi.waitFor(() => expect(w.a.get).toHaveBeenCalledTimes(1))
    const v = await world({ canPrompt: () => true })
    v.tips.show(published)
    v.tips.retry()
    // Another version before the answer: no sheet until the writer's press.
    v.tips.show({ ...published, contentVersion: 2 })
    await reach(v, 'changed')
    v.tips.retry()
    await vi.waitFor(() => expect(v.a.get).toHaveBeenCalledTimes(1))
  })

  it('is on at once when the article is already registered', async () => {
    const w = await world({
      server: {
        prepare: async () => ({ alreadyOn: true as const }),
        submit: async () => {},
      },
    })
    start(w)
    await reach(w, 'on')
  })

  it('fails when the send fails, and is on once the network confirms anyway', async () => {
    const w = await world()
    w.submit.mockRejectedValueOnce(new Error('lost'))
    start(w)
    await reach(w, 'ready')
    w.tips.run()
    await reach(w, 'failed')
    w.tips.confirmed()
    expect(w.tips.state()).toBe('on')
  })

  it('a refusal a press cannot change: no press prepares again; a new version does', async () => {
    const refusal = (code: string) =>
      Object.assign(new Error(code), { data: { code, message: code } })
    for (const code of [
      'NOT_AUTHOR',
      'NOT_PUBLISHED',
      'NOT_FOUND',
      'REGISTERED_ELSEWHERE',
    ]) {
      const w = await world()
      w.prepare.mockRejectedValueOnce(refusal(code))
      start(w)
      await reach(w, 'blocked')
      w.tips.retry()
      w.tips.run()
      expect(w.tips.state()).toBe('blocked')
      expect(w.prepare).toHaveBeenCalledTimes(1)
      expect(w.a.get).not.toHaveBeenCalled()
      // Another version of the article: a press checks it.
      w.tips.show({ ...published, contentVersion: 2 })
      expect(w.tips.state()).toBe('changed')
    }
    // Any other refusal may pass on a later press.
    const other = await world()
    other.prepare.mockRejectedValueOnce(refusal('SOMETHING_ELSE'))
    start(other)
    await reach(other, 'unavailable')
    other.tips.retry()
    await reach(other, 'ready')
  })

  it("the server's codes: a changed article, an earlier send, a send whose result is not known", async () => {
    const refusal = (code: string) =>
      Object.assign(new Error(code), { data: { code, message: code } })
    const changed = await world()
    changed.prepare.mockRejectedValueOnce(refusal('ARTICLE_CHANGED'))
    start(changed)
    await reach(changed, 'changed')
    changed.tips.run()
    expect(changed.a.get).not.toHaveBeenCalled()

    const pending = await world()
    pending.prepare.mockRejectedValueOnce(refusal('REGISTRATION_PENDING'))
    start(pending)
    await reach(pending, 'confirming')
    expect(pending.a.get).not.toHaveBeenCalled()
    pending.tips.confirmed()
    expect(pending.tips.state()).toBe('on')

    const unknown = await world()
    unknown.submit.mockRejectedValueOnce(refusal('SPONSOR_PENDING'))
    start(unknown)
    await reach(unknown, 'ready')
    unknown.tips.run()
    await reach(unknown, 'confirming')

    const refused = await world()
    refused.submit.mockRejectedValueOnce(refusal('SPONSOR_EXPIRED'))
    start(refused)
    await reach(refused, 'ready')
    refused.tips.run()
    await reach(refused, 'failed')
  })

  it("the sponsor's day and hour limits: said, and asked for again only on a press", async () => {
    const refusal = (code: string) =>
      Object.assign(new Error(code), { data: { code, message: code } })
    const budget = await world()
    budget.prepare.mockRejectedValueOnce(refusal('SPONSOR_BUDGET_REACHED'))
    start(budget)
    await reach(budget, 'budget')
    budget.tips.run()
    await new Promise((r) => setTimeout(r, 20))
    expect(budget.prepare).toHaveBeenCalledTimes(1)
    expect(budget.a.get).not.toHaveBeenCalled()
    expect(budget.tips.state()).toBe('budget')
    // Try again: one press, one request; the server says if the limit holds.
    budget.tips.retry()
    await reach(budget, 'ready')
    expect(budget.prepare).toHaveBeenCalledTimes(2)

    const limited = await world()
    limited.prepare.mockRejectedValueOnce(refusal('SPONSOR_RATE_LIMITED'))
    start(limited)
    await reach(limited, 'limited')
    await new Promise((r) => setTimeout(r, 20))
    expect(limited.prepare).toHaveBeenCalledTimes(1)
    expect(limited.a.get).not.toHaveBeenCalled()

    // Two other articles' requests are open: said apart from the hour limits.
    const waiting = await world()
    waiting.prepare.mockRejectedValueOnce(
      Object.assign(new Error('SPONSOR_RATE_LIMITED'), {
        data: {
          code: 'SPONSOR_RATE_LIMITED',
          message:
            'Too many registrations waiting for a signature. Try again in 5 min.',
        },
      })
    )
    start(waiting)
    await reach(waiting, 'waiting')
    await new Promise((r) => setTimeout(r, 20))
    expect(waiting.prepare).toHaveBeenCalledTimes(1)
    expect(waiting.a.get).not.toHaveBeenCalled()
    waiting.tips.retry()
    await reach(waiting, 'ready')
    expect(waiting.prepare).toHaveBeenCalledTimes(2)

    limited.tips.retry()
    await reach(limited, 'ready')
    expect(limited.prepare).toHaveBeenCalledTimes(2)
  })

  it('shows of the same version ask for no second request', async () => {
    const w = await world()
    start(w)
    await reach(w, 'ready')
    for (let i = 0; i < 5; i++) w.tips.show({ ...published })
    await new Promise((r) => setTimeout(r, 20))
    expect(w.prepare).toHaveBeenCalledTimes(1)
    expect(w.tips.state()).toBe('ready')
  })

  it('fails when the network does not confirm within its time', async () => {
    const codes: string[] = []
    const w = await world({ log: (code) => codes.push(code) })
    start(w)
    await reach(w, 'ready')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    w.tips.run()
    // Real waits only: a fake-timer wait would move the fake clock. Bounded by
    // time, not by a count of turns: hashing runs on a background thread, and
    // a busy machine can keep it waiting through any number of turns.
    const until = performance.now() + 20_000
    while (w.tips.state() !== 'confirming' && performance.now() < until) {
      await macrotask()
    }
    expect(w.tips.state()).toBe('confirming')
    await vi.advanceTimersByTimeAsync(CONFIRM_WITHIN_MS - 1)
    expect(codes).toEqual([])
    expect(w.tips.state()).toBe('confirming')
    await vi.advanceTimersByTimeAsync(1)
    expect(w.tips.state()).toBe('failed')
  })

  it('is idle with no article and drops a held request when the article goes', async () => {
    const w = await world()
    start(w)
    await reach(w, 'ready')
    w.tips.show(null)
    expect(w.tips.state()).toBe('idle')
    w.tips.run()
    expect(w.a.get).not.toHaveBeenCalled()
  })

  it('drops an answer that arrives after the article changed', async () => {
    const w = await world()
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const honest = w.prepare.getMockImplementation()!
    w.prepare.mockImplementationOnce(async (input) => {
      const answer = await honest(input)
      await gate
      return answer
    })
    start(w)
    await vi.waitFor(() => expect(w.prepare).toHaveBeenCalledTimes(1))
    const next = { ...published, contentVersion: 2 }
    w.tips.show(next)
    expect(w.tips.state()).toBe('changed')
    release()
    await new Promise((r) => setTimeout(r, 20))
    // The late first answer is dropped: nothing is held.
    expect(w.tips.state()).toBe('changed')
    w.tips.retry()
    await reach(w, 'ready')
    w.tips.run()
    await reach(w, 'confirming')
    // The held request is the second version's.
    expect(w.submit.mock.calls[0]![0].requestId).toBe('r2')
  })
})

describe('a hostile prepared entry, through the press', () => {
  const transfer = () =>
    new xdr.SorobanAuthorizedInvocation({
      function: contractFn(chain.tokenContractId, 'transfer', [
        new Address(WRITER).toScVal(),
        new Address(c(9)).toScVal(),
      ]),
      subInvocations: [],
    } as never)
  const cases: [string, Hostile, TurnOnTipsState][] = [
    ['another contract', { contract: c(40) }, 'refused'],
    ['another function', { fn: 'transfer' }, 'refused'],
    ['another author', { author: c(9) }, 'changed'],
    ['another signing account', { signer: c(9) }, 'refused'],
    ['a nested call', { subs: [transfer()] }, 'refused'],
  ]
  for (const [name, hostile, state] of cases) {
    it(`${name}: nothing is signed`, async () => {
      const w = await world()
      w.forge((v) => ({
        entry: { b64: entryB64(v, hostile), contexts: 1, expiration: EXPIRY },
      }))
      start(w)
      await reach(w, state)
      w.tips.run()
      await new Promise((r) => setTimeout(r, 20))
      expect(w.a.get).not.toHaveBeenCalled()
      expect(w.submit).not.toHaveBeenCalled()
    })
  }

  it('an expiry past the page’s own bound: nothing is signed', async () => {
    const w = await world()
    // The bound: the page's reading (SEQ) and the server's clock, plus 120.
    w.forge((v) => ({
      entry: { b64: entryB64(v), contexts: 1, expiration: SEQ + 121 },
    }))
    start(w)
    await reach(w, 'refused')
    w.tips.run()
    await new Promise((r) => setTimeout(r, 20))
    expect(w.a.get).not.toHaveBeenCalled()
    expect(w.submit).not.toHaveBeenCalled()
  })

  it('the expiry at the bound is held', async () => {
    const w = await world()
    w.forge((v) => ({
      entry: { b64: entryB64(v), contexts: 1, expiration: SEQ + 120 },
    }))
    start(w)
    await reach(w, 'ready')
  })
})

const hookSource = Object.values(
  import.meta.glob('../../hooks/passkey/useTurnOnTips.ts', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>
)[0]!

describe('the hook that loads it', () => {
  it('holds no value import of the check, the hash, the signer or the clock', () => {
    const imports = [...hookSource.matchAll(/^import[\s\S]*?from '([^']+)'/gm)]
    const heavy = imports.filter(
      ([text, from]) =>
        /lib\/passkey|lib\/balance|convex\/lib\/chain/.test(from!) &&
        !text.startsWith('import type')
    )
    expect(heavy).toEqual([])
    // They load from inside the hook, on the writer's first press.
    expect(hookSource).toContain("import('@/lib/passkey/turnOnTips')")
    expect(hookSource).toContain("import('@/lib/passkey/ledgerClock')")
  })
})

describe('what turning tips on loads', () => {
  /** Every local module reachable from `file` by static or dynamic import. */
  const reach = (file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file)) return seen
    seen.add(file)
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(
      /(?:from|import\()\s*'(@\/[^']+|\.{1,2}\/[^']+)'/g
    )) {
      const spec = m[1]!
      const base = spec.startsWith('@/')
        ? path.resolve(spec.slice(2))
        : path.resolve(path.dirname(file), spec)
      for (const ext of ['.ts', '.tsx', '/index.ts', '/index.tsx'])
        if (existsSync(base + ext)) {
          reach(base + ext, seen)
          break
        }
    }
    return seen
  }

  it('never the balance signer: registering an article signs no balance call', () => {
    const files = [
      ...reach(path.resolve('hooks/passkey/useTurnOnTips.ts')),
      ...reach(path.resolve('hooks/write/passkeyTips.ts')),
    ]
    expect(files.some((f) => f.endsWith('lib/passkey/approve.ts'))).toBe(true)
    expect(files.filter((f) => /lib\/balance\/passkeySigner/.test(f))).toEqual(
      []
    )
  })
})
