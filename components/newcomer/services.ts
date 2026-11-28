/**
 * What the first-tip sheet needs from the pieces under it. Each part has
 * one owner; the sheet calls these and never reaches past them:
 * - the passkey and the account: the passkey account and sign-in package;
 * - the gift (practice money with this browser's key) and the two-step
 *   deposit: the gift and sponsor package (PR 678's `BalanceSigner` seam);
 * - this browser's device key: the money layer's key store.
 *
 * `prepare()` runs when the sheet opens, so the tap that creates the
 * passkey awaits nothing of ours before the system prompt (Safari keeps the
 * tap's permission only for the call it makes at once). The server's
 * `giftMode` decides one prompt or two: switching is an answer, not a
 * rewrite.
 */

/** Never decided from the platform-authenticator check: Safari says no
 * and makes passkeys anyway. */
export type PasskeySupport = 'yes' | 'in-app' | 'no'

/** 'grant': the gift registers this browser's key; one prompt.
 * 'two-step': the reader's passkey approves the gift into the balance;
 * two prompts (no server path builds it yet: kept so the switch is
 * configuration). 'none': no first tip with a passkey now; no reason is
 * given, and the sheet asks for no passkey. */
export type GiftMode = 'grant' | 'two-step' | 'none'

export type Money = { cents: number; display: string; short?: string }

export type Prepared = {
  /** Opaque to the sheet: what `createPasskey` needs at the tap. */
  create: unknown
  mode: GiftMode
  /** The practice money a new account gets ("$5"). */
  gift: Money
  /** The per-tip limit (the money layer's, from the server). A first tip
   * is at most the smaller of this and the gift. */
  perTip: Money
}

/** Opaque to the sheet: what `openAccount` needs. */
export type CreatedPasskey = { readonly passkey: unknown }

export type OpenedAccount = {
  /** The account's Stellar address (C…). */
  address: string
}

export type DeviceKey = { publicKey: string; extractable: boolean }

/** Why the gift was refused. 'elsewhere': this account's practice money
 * is already on another browser (its key is not this one's). */
export type GiftRefusal =
  | 'run-out'
  | 'had-today'
  | 'network'
  | 'paused'
  | 'elsewhere'

export type GiftResult =
  | { ok: true }
  /** Sent and not yet confirmed: keep waiting, and ask again. */
  | { ok: 'pending' }
  | { ok: false; reason: GiftRefusal }

/** The gift's key for this browser: 'none' when the account has no
 * unspent practice money, so no key was registered. */
export type GiftKeyResult = GiftResult | { ok: 'none' }

/** The two-step path's second approval, prepared before its tap. */
export type PreparedDeposit = { readonly request: unknown }

/** The approval, signed by the passkey, not yet submitted. */
export type SignedDeposit = { readonly signed: unknown }

/** Thrown by the services, with what happened. */
export type NewcomerFailure =
  | 'cancelled' // the reader closed the system sheet: their choice
  | 'unsupported' // this browser cannot make a passkey after all
  | 'exists' // a passkey for this account is already on the device
  | 'expired' // the prepared challenge ran out
  | 'network' // no answer
  | 'second-tab' // another tab is already making this account
  | 'failed' // anything else

export class NewcomerError extends Error {
  constructor(
    readonly kind: NewcomerFailure,
    cause?: unknown
  ) {
    super(kind, cause === undefined ? undefined : { cause })
    this.name = 'NewcomerError'
  }
}

export interface NewcomerServices extends PhoneServices {
  support(): PasskeySupport
  /** When the sheet opens. */
  prepare(): Promise<Prepared>
  /** Whether a first tip with a passkey is available, as it changes (a
   * live query). Optional: without it, the answer from `prepare` holds. */
  watchAvailable?(onChange: (available: boolean) => void): () => void
  /** Called inside the tap, at once: the system prompt is its first await. */
  createPasskey(prepared: Prepared['create']): Promise<CreatedPasskey>
  /** Signs the new account in (the payments store binds to its session)
   * and asks the sponsor to deploy its account. Safe to call again with
   * the same passkey after a failure. */
  openAccount(passkey: CreatedPasskey): Promise<OpenedAccount>
  /** This browser's key, from the store the money layer signs with. */
  deviceKey(address: string): Promise<DeviceKey>
  /** 'grant': the practice money, with this key registered for it. */
  grantGift(input: {
    address: string
    devicePublicKey: string
  }): Promise<GiftResult>
  /** 'two-step': the practice money sent and the deposit prepared. */
  prepareDeposit(input: {
    address: string
    devicePublicKey: string
  }): Promise<PreparedDeposit>
  /** 'two-step': the second prompt, called inside its tap, at once.
   * Rejects with 'cancelled' when the reader closes the system sheet. */
  approveDeposit(prepared: PreparedDeposit): Promise<SignedDeposit>
  /** Submits it (the sponsor pays). Resolves when the balance can tip
   * from this browser. */
  submitDeposit(signed: SignedDeposit): Promise<void>
}

/** This phone's approval for practice money, prepared before its tap. */
export type PreparedPhone = { readonly request: unknown }
export type SignedPhone = { readonly signed: unknown }

/**
 * A signed-in passkey reader on a phone that cannot tip yet:
 * - practice money, a new phone: the grantor registers this browser's key
 *   for the unspent gift, with no prompt and no transfer
 *   (`registerGiftKey`);
 * - money the reader added, a new phone ('own'), or practice money whose
 *   key here ended ('renew'): one passkey prompt registers this browser's
 *   key for it.
 */
export interface PhoneServices {
  /** No prompt: this browser's key for the account's unspent practice
   * money. Idempotent for the same key. */
  registerGiftKey(): Promise<GiftKeyResult>
  /** When the sheet opens. */
  preparePhone(kind: 'own' | 'renew'): Promise<PreparedPhone>
  /** Inside the tap, at once: the passkey prompt. 'cancelled' when the
   * reader closes the system sheet. */
  approvePhone(prepared: PreparedPhone): Promise<SignedPhone>
  /** Resolves when this browser can tip from that money. */
  submitPhone(signed: SignedPhone): Promise<void>
}

let installed: NewcomerServices | null = null
let loading: Promise<NewcomerServices> | null = null

/** A fixture or a test installs its own; nothing else should. */
export function installNewcomerServices(services: NewcomerServices | null) {
  installed = services
  loading = null
}

/** The services: installed ones, else the live ones (loaded once). */
export function newcomerServices(): Promise<NewcomerServices> {
  if (installed) return Promise.resolve(installed)
  loading ??= import('./live/services').then((m) => m.liveServices())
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
  if (typeof scope.PublicKeyCredential !== 'function') return 'no'
  if (!scope.navigator?.credentials) return 'no'
  return 'yes'
}
