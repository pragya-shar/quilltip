/**
 * Turning tips on for a passkey writer: the writer's passkey signs the
 * article's registration (`Core.register_article`), with the account as
 * author and no shares to anyone.
 *
 * The passkey's system sheet shows the site, never the call, so the page
 * checks what it signs. Rules:
 * 1. Ready only while a verified request is held for exactly the article
 *    version on screen. Any change of article or version, or the request
 *    running out of time, leaves ready. The page prepares only on a press:
 *    never when an article is shown, never on a timer and never on a render
 *    (the server counts every prepare against the writer's limits).
 * 2. The page computes the article's reference and content hash itself, with
 *    the server's own canonical function, from the article it shows. A
 *    prepared request built on any other values is refused: the article
 *    changed, and no prompt opens.
 * 3. The press signs, byte for byte, the entry verified and held in memory.
 *    Nothing is fetched or awaited between the press and the system sheet
 *    (Safari opens a passkey prompt only from inside the tap). A press that
 *    prepares opens the sheet itself once the request is verified, but only
 *    while the browser still counts that press (`canPrompt`, the page's user
 *    activation); otherwise the request is held for the next press. A sheet
 *    that ends without a signature, opened that way or by the writer's own
 *    press, keeps the request held while it is still in time.
 * 4. A press while the request is being checked does nothing, and the state
 *    says so ('checking'): no prompt, no lost tap that looks like success.
 * 5. "On" only from the indexer's record of Core's event: the caller's
 *    `confirmed()`, or a prepare that answers the article is registered
 *    already (the server reads the same record). Never from the send alone.
 *
 * No React and no Stellar SDK. This module and what it imports load on the
 * writer's first press, never in a page's first load
 * (`hooks/passkey/useTurnOnTips.ts`).
 */
import {
  arweaveIdHex,
  articleContentHashHex,
  articleRefHex,
} from '@/convex/lib/chain/ids'
import {
  MAX_CLOCK_DISAGREEMENT,
  MAX_LEDGER_AGE_MS,
  MAX_SIGNATURE_LEDGERS,
  MIN_REQUEST_TIME_MS,
  MIN_SIGNATURE_LEDGERS,
  PasskeyApprovalRefused,
  approvePasskeyRequest,
  type PasskeyChain,
  type PasskeyRequest,
} from '@/lib/passkey/approve'
import type { AuthEntryToSign, LedgerClock } from '@/lib/balance/signer'
import { checkEntryToSign, type ExpectedCall } from './entryCheck'
import type { LedgerReading } from './ledgerClock'

export type TurnOnTipsState =
  | 'idle'
  | 'checking'
  | 'ready'
  | 'approving'
  | 'sending'
  | 'confirming'
  | 'on'
  | 'refused'
  | 'changed'
  | 'failed'
  /** The held request ran out of time: a press checks again. */
  | 'expired'
  /** The day's sponsored budget is spent: nothing until tomorrow. */
  | 'budget'
  /** This writer asked too often for now: try again later. */
  | 'limited'
  /** Two of this writer's other requests are open (prepared, not yet
   * signed or ended): try again once they end. */
  | 'waiting'
  /** The server refused for a reason a press cannot change (not the
   * author, not published, registered to another address), or the article
   * cannot be hashed: no press is offered. A new version shown checks again. */
  | 'blocked'
  /** No request could be made, and nothing was signed: the page's code
   * for this did not load (set by the hook), the server's prepare failed, or
   * the page has no ledger reading. A press tries again. */
  | 'unavailable'

/** The article as the page shows it, published. */
export type TipsArticle = {
  id: string
  authorId: string
  title: string
  /** The stored TipTap JSON, unchanged. */
  content: unknown
  contentVersion: number
  /** The article's Arweave transaction id, when the page shows one. */
  arweaveTxId?: string | null
}

/** What the server prepared for one article version. */
export type PreparedRegistration = {
  requestId: string
  articleId: string
  contentVersion: number
  /** The values the server built the call from, 32 bytes hex each. */
  articleRef: string
  contentHash: string
  arweaveId: string | null
  clock: LedgerClock
  /** Unix seconds: after this the request is refused. */
  maxTime: number
  /** The one entry to sign: the account's authorization of the call. */
  entry: AuthEntryToSign
}

/** The server's two calls. `prepare` receives the page's own values. */
export type TurnOnTipsServer = {
  prepare(input: {
    articleId: string
    contentVersion: number
    contentHash: string
    arweaveId: string | null
  }): Promise<PreparedRegistration | { alreadyOn: true }>
  submit(input: { requestId: string; signedEntry: string }): Promise<void>
}

export type TurnOnTipsOptions = {
  /** The writer's passkey account and its passkey, verified by the caller. */
  account: {
    address: string
    credentialId: string
    publicKey: string
    ruleId?: number
  }
  /** From the build, never from a server answer. */
  chain: PasskeyChain & { coreContractId: string }
  server: TurnOnTipsServer
  /** The page's own latest ledger reading (`lib/passkey/ledgerClock.ts`). */
  ledger: () => LedgerReading | null
  onChange?: (state: TurnOnTipsState) => void
  credentials?: Pick<CredentialsContainer, 'get'>
  now?: () => number
  /** Whether the browser still counts the writer's press, so the passkey
   * sheet may open now; `navigator.userActivation` by default. */
  canPrompt?: () => boolean
  /** Logged codes only; never a value. */
  log?: (code: string) => void
}

export type TurnOnTips = {
  state(): TurnOnTipsState
  /** The article version on screen; null when there is none. Never
   * prepares: a held request for another version is dropped. */
  show(article: TipsArticle | null): void
  /** From the tap itself. Does nothing unless the state is 'ready'. */
  run(): void
  /** Closes a passkey sheet nobody answered; the request stays held for one
   * more press. Does nothing once the passkey answered. */
  cancel(): void
  /** A press: prepares the article on screen, from 'idle' or after a
   * refusal, a failure, a change, a request that ran out of time or a
   * limit. Nothing else prepares. */
  retry(): void
  /** The network confirmed the registration. */
  confirmed(): void
  dispose(): void
}

/**
 * The code a server refusal carries (a `ConvexError`'s `data.code`, or a
 * `code` of its own); null for anything else, such as a lost connection.
 */
export function serverCode(error: unknown): string | null {
  const e = error as { data?: { code?: unknown }; code?: unknown } | null
  const code = e?.data?.code ?? e?.code
  return typeof code === 'string' ? code : null
}

/**
 * The per-writer limit on open requests: the server refuses with
 * `SPONSOR_RATE_LIMITED`, as for its other limits, and names the open
 * requests in its message.
 */
export function openRequestsFull(error: unknown): boolean {
  const message = (error as { data?: { message?: unknown } } | null)?.data
    ?.message
  return typeof message === 'string' && /waiting for a signature/i.test(message)
}

/** How long the network has to confirm a sent registration. */
export const CONFIRM_WITHIN_MS = 5 * 60_000
/** A held request is dropped this long before it would be refused as stale. */
export const HOLD_MARGIN_MS = 5_000
/** How often a check waits for the page's ledger reading, and how many times. */
export const LEDGER_WAIT_MS = 1_000
export const LEDGER_WAITS = 20

type Held = {
  key: string
  /** When the hold ends: before the server would refuse it as stale. */
  until: number
  /** The call the page computed; the signer checks the entry against it again. */
  expected: ExpectedCall
  /** Frozen: the exact bytes verified are the bytes signed. */
  request: Readonly<PasskeyRequest>
}

const BUSY: readonly TurnOnTipsState[] = [
  'approving',
  'sending',
  'confirming',
  'on',
]

/** The server's refusals a second press would get again. */
const REFUSED_FOR_GOOD: readonly string[] = [
  'NOT_AUTHOR',
  'NOT_PUBLISHED',
  'NOT_FOUND',
  'REGISTERED_ELSEWHERE',
]

/** States from which a press prepares (`retry`). */
const PRESS_PREPARES: readonly TurnOnTipsState[] = [
  'idle',
  'refused',
  'failed',
  'changed',
  'expired',
  'budget',
  'limited',
  'waiting',
  'unavailable',
]

/** The identity of an article version, as far as the registration covers it. */
function versionKey(a: TipsArticle): string {
  return JSON.stringify([
    a.id,
    a.authorId,
    a.contentVersion,
    a.title,
    a.content,
    a.arweaveTxId ?? null,
  ])
}

export function createTurnOnTips(o: TurnOnTipsOptions): TurnOnTips {
  const now = o.now ?? Date.now
  const canPrompt =
    o.canPrompt ??
    (() =>
      typeof navigator !== 'undefined' &&
      (navigator as { userActivation?: { isActive: boolean } }).userActivation
        ?.isActive === true)
  const log = o.log ?? ((code: string) => console.warn(`[turnOnTips] ${code}`))
  let state: TurnOnTipsState = 'idle'
  let article: TipsArticle | null = null
  let shownKey: string | null = null
  let held: Held | null = null
  /** Each check and each send has its own number; an older one's answer is dropped. */
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  /** Closes an open system sheet when the approval is dropped. */
  let sheet: AbortController | null = null
  /** The check running now was asked for by a press: once it holds a
   * request, the sheet may open without a second press. */
  let pressed = false

  const set = (next: TurnOnTipsState) => {
    if (disposed || state === next) return
    state = next
    o.onChange?.(next)
  }
  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  const later = (ms: number, fn: () => void) => {
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      fn()
    }, ms)
  }

  /** Sent, or maybe sent: "on" comes only from the network's confirmation. */
  const awaitConfirmation = () => {
    set('confirming')
    later(CONFIRM_WITHIN_MS, () => {
      if (state === 'confirming') {
        log('NOT_CONFIRMED')
        set('failed')
      }
    })
  }

  /** The bound the signer will use, from the page's own fresh reading. */
  function readingBound(
    clock: LedgerClock
  ): { reading: LedgerReading; maxExpiration: number } | 'wait' | 'refuse' {
    const reading = o.ledger()
    const t = now()
    if (
      !reading ||
      !Number.isInteger(reading.sequence) ||
      reading.sequence <= 0 ||
      t - reading.readAt > MAX_LEDGER_AGE_MS ||
      reading.readAt > t + 5_000
    ) {
      return 'wait'
    }
    if (
      !Number.isInteger(clock.sequence) ||
      clock.sequence <= 0 ||
      clock.sequence - reading.sequence > MAX_CLOCK_DISAGREEMENT
    ) {
      return 'refuse'
    }
    return {
      reading,
      maxExpiration:
        Math.min(reading.sequence, clock.sequence) + MAX_SIGNATURE_LEDGERS,
    }
  }

  function check(): void {
    const a = article
    clearTimer()
    held = null
    if (!a) {
      set('idle')
      return
    }
    const mine = ++generation
    const key = versionKey(a)
    set('checking')
    void (async () => {
      let contentHash: string
      let articleRef: string
      try {
        contentHash = await articleContentHashHex({
          articleId: a.id,
          authorId: a.authorId,
          title: a.title,
          content: a.content,
          contentVersion: a.contentVersion,
        })
        articleRef = await articleRefHex(a.id)
      } catch {
        if (mine !== generation) return
        log('CONTENT_UNANCHORED')
        set('blocked')
        return
      }
      const arweaveId = arweaveIdHex(a.arweaveTxId)
      let prepared: PreparedRegistration | { alreadyOn: true }
      try {
        prepared = await o.server.prepare({
          articleId: a.id,
          contentVersion: a.contentVersion,
          contentHash,
          arweaveId,
        })
      } catch (error) {
        if (mine !== generation) return
        const code = serverCode(error)
        log(code ?? 'PREPARE_FAILED')
        // The server's own anchor is another version than the page's.
        if (code === 'ARTICLE_CHANGED') set('changed')
        // An earlier send for this article may still land.
        else if (code === 'REGISTRATION_PENDING') awaitConfirmation()
        else if (code === 'SPONSOR_BUDGET_REACHED') set('budget')
        else if (code === 'SPONSOR_RATE_LIMITED')
          set(openRequestsFull(error) ? 'waiting' : 'limited')
        else if (code && REFUSED_FOR_GOOD.includes(code)) set('blocked')
        else set('unavailable')
        return
      }
      if (mine !== generation) return
      if ('alreadyOn' in prepared) {
        set('on')
        return
      }
      if (
        prepared.articleId !== a.id ||
        prepared.contentVersion !== a.contentVersion ||
        prepared.articleRef !== articleRef ||
        prepared.contentHash !== contentHash ||
        prepared.arweaveId !== arweaveId
      ) {
        log('ARTICLE_CHANGED')
        set('changed')
        return
      }
      const expected: ExpectedCall = {
        call: 'register_article',
        articleRef,
        contentHash,
        arweaveId,
      }
      verify(mine, key, prepared, expected, 0)
    })()
  }

  /** Checks the prepared entry against the page's values; holds it when it passes. */
  function verify(
    mine: number,
    key: string,
    prepared: PreparedRegistration,
    expected: ExpectedCall,
    waits: number
  ): void {
    if (mine !== generation || disposed) return
    const bound = readingBound(prepared.clock)
    if (bound === 'wait') {
      if (waits >= LEDGER_WAITS) {
        log('LEDGER_UNKNOWN')
        set('unavailable')
        return
      }
      later(LEDGER_WAIT_MS, () =>
        verify(mine, key, prepared, expected, waits + 1)
      )
      return
    }
    if (bound === 'refuse') {
      log('LEDGER_DISAGREES')
      set('refused')
      return
    }
    const checked = checkEntryToSign(
      prepared.entry.b64,
      expected,
      o.account.address,
      o.chain,
      prepared.entry.expiration,
      bound.maxExpiration
    )
    if (!checked.ok) {
      log(checked.code)
      // Other values than the page's own: the article changed under it.
      set(checked.code === 'ENTRY_ARGUMENTS' ? 'changed' : 'refused')
      return
    }
    const until = prepared.maxTime * 1000 - MIN_REQUEST_TIME_MS - HOLD_MARGIN_MS
    if (
      !Number.isInteger(prepared.maxTime) ||
      now() >= until ||
      prepared.entry.expiration < bound.reading.sequence + MIN_SIGNATURE_LEDGERS
    ) {
      // Too little time left to sign: a press checks again.
      log('REQUEST_STALE')
      set('expired')
      return
    }
    const entry: AuthEntryToSign = Object.freeze({
      b64: prepared.entry.b64,
      contexts: prepared.entry.contexts,
      expiration: prepared.entry.expiration,
    })
    hold({
      key,
      until,
      expected,
      request: Object.freeze({
        requestId: prepared.requestId,
        clock: Object.freeze({ ...prepared.clock }),
        maxTime: prepared.maxTime,
        payload: Object.freeze({
          kind: 'auth' as const,
          entries: Object.freeze([entry]) as AuthEntryToSign[],
        }),
      }),
    })
    // One press, one prompt: the press that prepared opens the sheet, while
    // the browser still counts it.
    if (pressed) {
      pressed = false
      if (canPrompt()) run()
    }
  }

  /** Holds a verified request until shortly before it would be stale. */
  function hold(next: Held): void {
    held = next
    set('ready')
    // Rule 1: leave ready before the request runs out of time; a press
    // checks again (no prepare on a timer).
    later(Math.max(0, next.until - now()), () => {
      if (state !== 'ready') return
      held = null
      set('expired')
    })
  }

  function run(): void {
    if (disposed || state !== 'ready' || !held || !article) return
    if (versionKey(article) !== held.key) {
      pressed = true
      check()
      return
    }
    const kept = held
    const { request, expected } = held
    held = null
    clearTimer()
    const mine = ++generation
    set('approving')
    sheet = new AbortController()
    // The system sheet opens inside this call, from the tap.
    approvePasskeyRequest(
      {
        account: o.account.address,
        credentialId: o.account.credentialId,
        publicKey: o.account.publicKey,
        ...(o.account.ruleId !== undefined ? { ruleId: o.account.ruleId } : {}),
        chain: o.chain,
        expected,
        ledger: o.ledger,
        credentials: o.credentials,
        now,
        signal: sheet.signal,
      },
      request
    ).then(
      (signed) => {
        sheet = null
        if (mine !== generation) return
        if (signed.kind !== 'auth' || signed.signedEntries.length !== 1) {
          log('SIGNED_SHAPE')
          set('failed')
          return
        }
        set('sending')
        o.server
          .submit({
            requestId: signed.requestId,
            signedEntry: signed.signedEntries[0]!,
          })
          .then(
            () => {
              if (mine !== generation) return
              awaitConfirmation()
            },
            (error: unknown) => {
              if (mine !== generation) return
              const code = serverCode(error)
              log(code ?? 'SUBMIT_FAILED')
              // Signed and maybe sent: never "nothing was sent".
              if (code === 'SPONSOR_PENDING') awaitConfirmation()
              else set('failed')
            }
          )
      },
      (error: unknown) => {
        sheet = null
        if (mine !== generation) return
        const code =
          error instanceof PasskeyApprovalRefused
            ? error.code
            : 'PASSKEY_FAILED'
        // No prompt was opened for these: prepare again, ask nothing.
        if (
          code === 'REQUEST_STALE' ||
          code === 'LEDGER_UNKNOWN' ||
          code === 'LEDGER_DISAGREES'
        ) {
          log(code)
          pressed = true
          check()
          return
        }
        log(code)
        // A sheet that ended without a signature (closed, timed out, or
        // refused by a browser that no longer counted the press), whether
        // the press that prepared opened it or the writer's own: the
        // request stays held for one press, with no new request.
        if (code === 'PASSKEY_CANCELLED' && now() < kept.until) {
          hold(kept)
          return
        }
        set('refused')
      }
    )
  }

  return {
    state: () => state,
    show(next) {
      if (disposed) return
      const key = next ? versionKey(next) : null
      article = next
      if (key === shownKey) return
      shownKey = key
      pressed = false
      // A request already approved or sent stays with the version it was for.
      if (BUSY.includes(state)) return
      if (!next) {
        generation++
        clearTimer()
        held = null
        set('idle')
        return
      }
      // Nothing asked yet: the press prepares the version then on screen.
      if (state === 'idle') return
      // A request checked or held was for another version: a press asks again.
      generation++
      clearTimer()
      held = null
      set('changed')
    },
    run: () => run(),
    // The approval ends as one the person closed (PASSKEY_CANCELLED).
    cancel: () => sheet?.abort(),
    retry() {
      if (disposed) return
      // 'changed': the page shows the article live, so a new check is
      // made against the version on screen now. The limits are asked again
      // only on this press; the server says whether they still hold.
      if (PRESS_PREPARES.includes(state)) {
        pressed = true
        check()
      }
    },
    confirmed() {
      if (disposed) return
      pressed = false
      generation++
      clearTimer()
      held = null
      set('on')
    },
    dispose() {
      disposed = true
      generation++
      clearTimer()
      held = null
      sheet?.abort()
      sheet = null
    },
  }
}
