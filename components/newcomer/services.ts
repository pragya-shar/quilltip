import type { SupersededReason } from '@/lib/auth/moved'
import { hasWebAuthn } from '@/lib/passkey/support'
import type { AcceptedBefore } from '@/lib/payments/pressRule'
import type { FirstPrepared, FirstTipRequest } from '@/lib/payments/types'
import type { RefillAnswer } from '@/lib/pocket/practiceRefill'
import type { HeldEnd, HeldFirstTip } from './live/heldTip'

/**
 * What the first-tip sheet needs from the pieces under it. Each part has
 * one owner; the sheet calls these and never reaches past them:
 * - the passkey and the account: the passkey account and sign-in package;
 * - the gift (practice money with this browser's key): the gift and
 *   sponsor package;
 * - this browser's device key: the money layer's key store.
 *
 * `prepare()` runs when the sheet opens, so the tap that creates the
 * passkey awaits nothing of ours before the system prompt (Safari keeps the
 * tap's permission only for the call it makes at once). No passkey signs
 * a balance call here: the gift needs only the passkey's creation.
 */

/** Never decided from the platform-authenticator check: Safari says no
 * and makes passkeys anyway. */
export type PasskeySupport = 'yes' | 'in-app' | 'no'

/** 'grant': the gift registers this browser's key; one prompt. 'save': the
 * network costs too much for a first gift now; the tip can be saved, and is
 * sent when the network is cheaper. 'none': no first tip with a passkey
 * now; no reason is given, and the sheet asks for no passkey. */
export type GiftMode = 'grant' | 'save' | 'none'

export type Money = { cents: number; display: string; short?: string }

/** What a first tip with a passkey gives, as the sheet says it. */
export type Offer = Pick<Prepared, 'mode' | 'gift' | 'perTip' | 'days'>

export type Prepared = {
  /** Opaque to the sheet: what `createPasskey` needs at the tap. */
  create: unknown
  mode: GiftMode
  /** The practice money a new account gets ("$5"). */
  gift: Money
  /** The per-tip limit (the money layer's, from the server). A first tip
   * is at most the smaller of this and the gift. */
  perTip: Money
  /** 'save' only: how many days a saved tip is kept. */
  days?: number
  /** Whether this browser can hold a device key that script cannot read
   * (the money layer's own check). 'no': this tip needs a wallet, and the
   * sheet says so before any passkey. Absent means 'yes'. */
  keys?: 'yes' | 'no'
  /** A passkey made in this tab whose answer was lost (kept across a
   * reload): no new passkey; the sheet offers the sign-in with this one. */
  lost?: CreatedPasskey
}

/** Opaque to the sheet: what `openAccount` needs. */
export type CreatedPasskey = { readonly passkey: unknown }

/** Opaque to the sheet: the signed-in passkey account. No address: it
 * may change until the account is deployed, and the grant finds the
 * account on the server. */
export type OpenedAccount = {
  readonly account: unknown
  /** The user the account signed in as, named by that sign-in's own answer
   * and never read from this browser's storage, which another tab writes too.
   * The bar sends this tip only from that user's session. */
  readonly user?: string
}

export type DeviceKey = { publicKey: string; extractable: boolean }

/** See `NewcomerServices.grantWatch`. */
export type GrantWatch = {
  mark(): void
  changed(signal: AbortSignal): Promise<void>
  funded(signal: AbortSignal): Promise<void>
  close(): void
}

/** Why the gift was refused. 'elsewhere': this account's practice money
 * is already on another browser (its key is not this one's).
 * 'phones-today': practice money already went to two new phones today. */
export type GiftRefusal =
  /** The practice treasury is low (no day is named: it refills on no
   * schedule the reader sees). */
  | 'empty'
  /** The account's deploy failed with no retry left. */
  | 'account-failed'
  /** The account's deploy costs more than Quilltip pays: it did not open. */
  | 'account-fee'
  /** The gift's transaction costs more than Quilltip pays; nothing was
   * sent. */
  | 'fee'
  | 'key-unprotected'
  /** Practice money does not go to this account (after a proven conflict
   * moved it, for an account the sheet made). Final. */
  | 'not-passkey'
  /** The session is older than the grant allows: a passkey sign-in, then
   * the grant once more. */
  | 'sign-in-again'
  /** Practice money could not be checked this time (an earlier grant of
   * this account is still being settled): Try again. */
  | 'retry-later'
  /** Any other definite refusal of the grant (the server answered, and
   * nothing was sent): never asked again on its own. */
  | 'refused'
  | 'run-out'
  | 'had-today'
  | 'connection-limit'
  | 'phones-today'
  | 'network'
  | 'paused'
  | 'elsewhere'
  | 'rate-limited'
  | 'price'
  /** Practice money is not for this account (an earlier grant of it was
   * closed): final. */
  | 'account-in-use'
  /** Practice money could not be checked this time: Try again. */
  | 'retry-later'
  /** A saved first tip of this account waits for its gift. */
  | 'already-saved'
  /** The server found another account signed in than the one this gift is
   * for: nothing was asked for either. */
  | 'reader-changed'

/** Why a tip was not saved (`mode: 'save'`). The account and its passkey
 * are there in each. */
export type SaveRefusal =
  /** No tip can be saved now: the queue is full, or the network is cheap
   * again (the offer is read again). */
  | 'save-closed'
  /** Too many saved today, by this account or on this connection. */
  | 'save-limit'
  /** This account has a saved tip, from another browser. */
  | 'already-saved'
  /** This account had practice money or a tip before. */
  | 'not-first'
  /** The article is gone, its text changed, or it takes no tips now. */
  | 'article'

/** Every reason a tip was not saved: its own, and those a first gift has
 * too. `device`: this browser keeps no key for it. */
export type SaveNo =
  | SaveRefusal
  | 'device'
  | 'key-unprotected'
  | 'not-passkey'
  | 'price'
  | 'reader-changed'
  | 'sign-in-again'

export type SaveResult =
  /** Signed, and kept by Quilltip until `endsAt` (the server's clock). */
  | { ok: true; endsAt: number }
  /** Definitely not saved. */
  | { ok: false; reason: SaveNo }
  /** Saved by an earlier ask of this press, and over since: sent, or ended
   * for the reason named (`savedTips.mine` tells the reader). */
  | { ok: 'over'; ended?: string }
  /** Never signed in its minutes: a new request starts afresh. */
  | { ok: 'lapsed' }
  /** Never saved: the id is one of an earlier number. The same press asks once
   * more under the present one. */
  | { ok: 'old-id'; tipRevision: string }
  /** The press was too old before anything was signed (`pressTooOld`): not
   * saved, and nothing of it waits. */
  | { ok: 'old' }
  /** No answer: it may be saved. The same request finds out. */
  | { ok: 'unknown' }

export type GiftResult =
  /** `prepared`: the first tip, prepared with the granted key, when the
   * ask sent its `tip` and the server made it. `accepted`: that tip was sent
   * before, by an earlier press. Neither: the bar asks for it itself, and
   * hears why. `hold`: the press's held tip as the server's answer left it
   * (`accepted`, `waiting`, `failed`), when there is one. */
  | {
      ok: true
      prepared?: FirstPrepared
      accepted?: AcceptedBefore
      hold?: 'accepted' | 'waiting' | 'failed'
    }
  /** Sent and not yet confirmed: keep waiting, and ask again.
   * `account`: the server last said the account is not open yet. */
  | { ok: 'pending'; account?: 'not-open' }
  /** `savesTips`: refused for its fee where first tips can be saved for
   * later, so the offer can be another one now (`offerNow`). */
  | { ok: false; reason: GiftRefusal; resetAt?: number; savesTips?: true }

/** The gift's key for this browser: 'none' when the account has no
 * unspent practice money, so no key was registered. */
export type GiftKeyResult = GiftResult | { ok: 'none' }

/** Thrown by the services, with what happened. */
export type NewcomerFailure =
  | 'cancelled' // the reader closed the system sheet: their choice
  | 'unsupported' // this browser cannot make a passkey after all
  | 'exists' // a passkey for this account is already on the device
  | 'expired' // the prepared challenge ran out
  | 'network' // no answer: the outcome is unknown
  | 'second-tab' // another tab is already making this account
  | 'accounts-paused' // new accounts are paused on the server
  | 'not-recognized' // signInWithPasskey: the account never opened
  /** signInWithPasskey: its challenge is not here yet, so no prompt
   * opened; nothing changed, and the next tap opens it. */
  | 'not-ready'
  /** No passkey now, before the prompt: `busy` says which limit. */
  | 'busy'
  /** After the prompt: a passkey was saved and no account was made (this
   * network's account limit). Final for this passkey. */
  | 'network-full'
  /** signInWithPasskey: no account yet while a late answer may still make
   * it; try again at `retryAt`. */
  | 'not-yet'
  /** signInWithPasskey: the account exists, with a passkey that is not on
   * this device. */
  | 'account-elsewhere'
  /** Before the prompt: another account's session signed this page out,
   * and it was not loaded again. No passkey is made here. */
  | 'page-retired'
  /** Before the prompt (this page holds a session) or after it (the
   * server saw one): a signed-in reader makes no new account. Nothing was
   * sent. */
  | 'signed-in'
  /** After the prompt: this reader's flow was let go (a sign-out) before
   * its answer was sent. Nothing was sent; nobody is told. */
  | 'stopped'
  /** Site storage could not save a session before sending the sign-in. */
  | 'storage'
  /** Another tab settled a newer sign-in or sign-out before this press finished. */
  | 'superseded'
  | 'failed' // anything else

/** Which limit made `busy`: this network's accounts, this network's
 * requests, or everyone's. */
export type BusyCause = 'network' | 'requests' | 'shared'

export type SupersededDetail = {
  readonly reason: SupersededReason
  readonly created: boolean
}

export class NewcomerError extends Error {
  constructor(
    readonly kind: NewcomerFailure,
    cause?: unknown,
    /** `busy`: which limit; `not-yet`: when to try again (ms); `superseded`:
     * why the press was dropped and whether a new account was created;
     * `not-ready`: settles once the prompt's challenge is here, or none
     * came. */
    readonly detail: {
      busy?: BusyCause
      retryAt?: number
      superseded?: SupersededDetail
      ready?: Promise<unknown>
    } = {}
  ) {
    super(kind, cause === undefined ? undefined : { cause })
    this.name = 'NewcomerError'
  }
}

export interface NewcomerServices extends PracticeKeyServices {
  support(): PasskeySupport
  /** A line was chosen: the offer's plain reads (queries), for the next
   * `prepare()`, made once the services can reach the server (until then
   * they wait). No challenge is asked for and nothing is kept on the
   * server, so no rate budget is spent. Optional. */
  warm?(): void
  /** When the sheet opens: the offer, then the registration's challenge. */
  prepare(
    /** Told what the offer is as soon as it is read, before the
     * registration's challenge, so the sheet can say it. */
    onOffer?: (offer: Offer) => void,
    /** A reader signed in here makes no passkey: the offer alone, with no
     * registration asked for. */
    signedIn?: boolean
  ): Promise<Prepared>
  /** Whether a first tip with a passkey is available, as it changes (a
   * live query). Optional: without it, the answer from `prepare` holds. */
  watchAvailable?(onChange: (available: boolean) => void): () => void
  /** Called inside the tap, at once: the system prompt is its first await.
   * Resolves once a passkey exists, also when the answer to its
   * registration was lost: openAccount then rejects 'network', and the
   * flow signs in with this passkey. Never 'network' once a passkey
   * exists: a later press would make no new passkey. `stopped`: read
   * once the device has answered; true then sends nothing, and the call
   * rejects 'stopped' (no account, no session). */
  createPasskey(
    prepared: Prepared['create'],
    stopped?: () => boolean
  ): Promise<CreatedPasskey>
  /** Each prompt uses its challenge, and the next one is asked for when it
   * ends: null with one here for a press now, else the wait for it. */
  nextChallenge?(prepared: Prepared['create']): Promise<unknown> | null
  /** The system's passkey prompt of the call under way. `open`: it is up
   * and nothing was answered or sent. `cancel` closes it, so that call
   * rejects 'cancelled'; it does nothing once the device has answered. */
  passkeyPrompt?: { open(): boolean; cancel(): void }
  /** XLM's price in USD at a press that can lead to a handed tip (the
   * passkey press, a signed-in start, Try again), read at once; null when
   * it cannot be read. The bar's send is judged against it, and a tip
   * with none is never handed. */
  notePress(): Promise<number | null>
  /** Sends the registration once and signs the new account in (the
   * payments store binds to its session); asks for the deploy without
   * waiting for it. The flow keeps one call in flight. 'network' means the
   * outcome is unknown: the account may exist. After one 'network', Try
   * again calls it once more: the same answer, sent again while its
   * challenge lasts ('expired' when it does not), with no prompt. */
  openAccount(
    passkey: CreatedPasskey,
    /** The run that opens it: the run's end. Only that run's key step may
     * skip its reads for the account made just now (`deviceKey`). */
    run?: AbortSignal
  ): Promise<OpenedAccount>
  /** After an unknown outcome: a passkey sign-in with the passkey just
   * made (one system prompt, called inside the tap). Resolves when the
   * account exists; rejects 'not-recognized' when it never opened. The
   * challenge offers only this passkey. The flow calls it after the
   * registration was sent once more and still had no answer, or ran out of
   * time. Without it, Try again then tries nothing. */
  signInWithPasskey?(passkey: CreatedPasskey): Promise<OpenedAccount>
  /** Whether this browser's passkey sheet can offer a nearby phone (the
   * QR route) for a passkey that is not on this device. */
  nearbyPhone?(): boolean
  /** A passkey sign-in with no passkey named, so the system may offer a
   * nearby phone: one system prompt, called inside the tap, its challenge
   * asked for when the account was found to be elsewhere. Rejects
   * 'not-ready' when that challenge is not here yet (no prompt opened),
   * 'cancelled' when the system sheet was closed. */
  signInAnyPasskey?(): Promise<OpenedAccount>
  /** The signed-in account's own passkey (its credential id), as the server
   * keeps it; null when it is not known. No prompt. */
  accountPasskey?(): Promise<string | null>
  /** Watches the reader's money state on the server (an account deployed,
   * a grant sent or indexed) while a first grant is pending: one watch for
   * the whole wait. `mark` takes the value seen as an ask leaves;
   * `changed` resolves once the value differs from that mark (at once if it
   * already does) and never while nothing changes; `funded` resolves once
   * the reader's gift is in their open balance (at once if it is) and never
   * without it; `close` lets it go. */
  grantWatch?(): GrantWatch
  /** Asks for the challenge of a sign-in bound to this passkey, so its
   * later tap opens the prompt at once. No prompt. The answer, where there
   * is one: `here`, a tap opens it now; `refused`, the server gives none
   * now; `no-answer`, none came. */
  readySignIn?(
    credentialId: string
  ): Promise<'here' | 'refused' | 'no-answer'> | void
  /** Nobody waits to tap for that sign-in any more: its challenge is not
   * renewed. */
  restSignIn?(credentialId: string): void
  /** True only if the server scheduled another attempt to open the account. */
  retryAccount?(): Promise<boolean>
  /** The offer as it is for `reader` now, with no challenge: read after a
   * refusal that a change of the network's price may have made, where first
   * tips can be saved. Null when it cannot be read. */
  offerNow?(reader: string | null): Promise<Offer | null>
  /** The prepared challenge is no longer needed (the sheet closed). */
  dispose?(prepared: Prepared['create']): void
  /** This browser's key, from the store the money layer signs with: the
   * same key until the first grant confirms. An extractable key is refused
   * by the flow. */
  deviceKey(input?: {
    signal?: AbortSignal
    reader?: string | null
  }): Promise<DeviceKey>
  /** The practice money, with this key registered for it. */
  grantGift(input: {
    devicePublicKey: string
    extractable: boolean
    /** Aborted when the run that asked ends: nothing is sent after it. */
    signal?: AbortSignal
    /** The reader the run is for: nothing is sent while another is
     * signed in (or none). */
    reader?: string | null
    /** Called as the grant's request leaves for the server (not when an
     * ask returns without sending: a setup that waits, another tab's). */
    sent?: () => void
    /** Called when the server answered that this grant must wait: from then
     * on the ask only watches for it, and the server prepares nothing. */
    waiting?: () => void
    /** The first tip's request: the server prepares it once the grant is
     * sent and indexed, and nothing for it before. */
    tip?: Omit<FirstTipRequest, 'prepared'>
  }): Promise<GiftResult>
  /**
   * The first tip held by Quilltip for this press, asked for beside the
   * gift and signed here with the device key under this browser's signing
   * bounds. The server accepts it once the gift lands, with or without this
   * page. Null when there is none (the server has no held tips, refused
   * it, or this browser would not sign it): nothing is held then, and the
   * press goes on as before.
   */
  holdFirstTip?(input: {
    tip: Omit<FirstTipRequest, 'prepared'>
    devicePublicKey: string
    extractable: boolean
    /** The press's price: the signing bound. */
    priceUsd: Promise<number | null>
    /** The payout address the article page was rendered with. */
    payTo: string | null
    signal?: AbortSignal
    reader?: string | null
    /** The hold answered, before its signature leaves: its request id and
     * its end on this page's clock. */
    onHold?: (held: { requestId: string; endsAt: number }) => void
  }): Promise<HeldFirstTip | null>
  /** Waits for the held tip to be accepted or to fail on the server, or
   * for its end by this page's clock, or for the run's end (`signal`). */
  heldEnd?(held: HeldFirstTip, signal?: AbortSignal): Promise<HeldEnd>
  /** Lets the held tip go, so it is never accepted: 'accepted' when it
   * already was, 'unknown' with no answer. */
  releaseHeld?(held: HeldFirstTip): Promise<'accepted' | 'released' | 'unknown'>
  /**
   * `mode: 'save'`: the press's tip, signed here with the device key under
   * this browser's signing bounds and kept by Quilltip until the network is
   * cheaper. The same `requestId` is the same tip: asked again after a lost
   * answer, never a second one.
   */
  saveFirstTip?(input: {
    tip: Omit<FirstTipRequest, 'madeAt' | 'prepared'>
    devicePublicKey: string
    extractable: boolean
    /** The press's price: the signing bound. */
    priceUsd: Promise<number | null>
    /** When the reader pressed, by the wall clock: an old press fixes and
     * signs nothing (`pressTooOld`). */
    pressedAt: number
    /** The payout address the article page was rendered with. */
    payTo: string | null
    /** Aborted when the run that asked ends: nothing is sent after it. */
    signal?: AbortSignal
    reader?: string | null
  }): Promise<SaveResult>
}

/**
 * A signed-in passkey reader's phone and the practice money. The grantor
 * registers this browser's key for the unspent gift, with no prompt and no
 * transfer: on a new phone, and when this phone's key has ended (a new
 * device key each time). A passkey reader holds no money but practice money.
 */
export interface PracticeKeyServices {
  /** No prompt: a new key on this browser for the account's unspent
   * practice money. When this browser still holds the previous granted
   * key, the call proves it (a renewal, which does not count as a new
   * phone); otherwise it is a new phone. Idempotent for the same key. */
  registerGiftKey(input?: {
    signal?: AbortSignal
    reader?: string | null
    /** Only a renewal proven by the key this browser holds: never a
     * request without that proof (a new phone is a visible step). */
    renewOnly?: boolean
  }): Promise<GiftKeyResult>
  /** Practice money again, with a new key of this phone for all of it
   * (`practice.grantDaily`): one ask, for the offer `refillFor` alone. After
   * a lost answer the same call sends the same key, and the server gives
   * the first answer. No prompt; `SIGN_IN_AGAIN` asks for one. */
  giftAgain?(input: {
    refillFor: string
    reader: string
  }): Promise<RefillAnswer>
  /** This browser's practice key for the signed-in account: none held,
   * or held with its end (ms), ended or not. */
  giftKey(): Promise<
    | { held: false }
    | {
        held: true
        endsAt: number
        /** How long it has left, by the server's ledgers (no device clock):
         * the live services give it. */
        leftMs?: number
      }
  >
  /** The signed-in account's id, or null. */
  account(): string | null
  /** The account this page load belongs to: the first one its connection
   * took, whatever another tab has stored since. Null while it has none. */
  pageReader?(): string | null
  /** Forgets this browser's practice key (sign-out). */
  /** This browser's practice keys of the account: at sign-out, the
   * account read last; with `reader`, only that reader's own account. */
  forgetGiftKey(input?: { reader?: string | null }): Promise<void>
}

let installed: NewcomerServices | null = null
let loading: Promise<NewcomerServices> | null = null

/** A fixture or a test installs its own; nothing else should. */
export function installNewcomerServices(services: NewcomerServices | null) {
  installed = services
  loading = null
}

/** Whether a fixture or a test installed its own services. */
export function servicesInstalled(): boolean {
  return installed !== null
}

/** The services: installed ones, else the live ones (loaded once). */
export function newcomerServices(): Promise<NewcomerServices> {
  if (installed) return Promise.resolve(installed)
  // Only with the first tip on: the switch is a build constant, so with it
  // off the live services (and the Convex code they use) are not built in.
  loading ??=
    process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'
      ? import('./live/services').then((m) => m.liveServices())
      : Promise.reject(new Error('The first tip is off in this build.'))
  return loading
}

/** In-app browsers that cannot make a passkey (their own web views). */
const IN_APP =
  /\b(FBAN|FBAV|Instagram|Line\/|MicroMessenger|TikTok|musical_ly|Snapchat|LinkedInApp|Twitter|GSA\/)/i

/** What this browser can do, from what it says about itself. */
export function detectSupport(
  scope: {
    PublicKeyCredential?: unknown
    navigator?: { userAgent?: string; credentials?: unknown }
  } = globalThis as never
): PasskeySupport {
  const agent = scope.navigator?.userAgent ?? ''
  if (IN_APP.test(agent)) return 'in-app'
  return hasWebAuthn(scope) ? 'yes' : 'no'
}
