import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import {
  NewcomerError,
  detectSupport,
  type GiftRefusal,
  type NewcomerServices,
  type PasskeySupport,
  type Prepared,
} from '../../../components/newcomer/services'
import { signedInHere } from '../../../lib/passkey/signedInHere'
import { ACCOUNT, session } from './session'

// The services under the first-tip sheet, answering as the passkey
// account, the gift and the money layer will (the interface is
// components/newcomer/services.ts), with times and refusals set by the
// address. The passkey is the browser's own WebAuthn call, so a virtual
// authenticator (or a test's stand-in for the system sheet) answers it and
// a test can count the prompts.
//
//   ?mode=       grant (default), none
//   ?offerMs=    the offer is read this long after the open (default 40),
//                the challenge after ?prepareMs= more
//   ?offer=held  the offer is read once the test lets it go
//                (`window.__letOfferGo()`), never by the clock
//   ?support=    yes, in-app, no (default: what the browser says)
//   ?prepare=    offline: the sheet opens with no answer (then answers)
//   ?account=    fail, fail-once
//   ?gift=       run-out, had-today, paused, network, network-once,
//                pending-once (sent, confirmed on the second ask),
//                account-fee-once (retry declined, a second ask would pay)
//   ?key=        fail-once, pending-once, run-out, had-today, phones-today,
//                paused (the
//                practice money's key, no prompt); ?keyMs= its wait;
//                live: the live services ask for it, as the product does
//                (over HTTP, the test answers the deployment)
//   ?create=     signed-in: the server finds a session at the passkey's
//                finish (stored in this browser, not yet read by the page)
//                and makes no account
//   ?openMs= ?giftMs=   waits, in ms
//
// Counted for the tests: `window.__giftAsks`, how often the gift was asked
// for, `window.__keyAsks`, how often its key was, and `window.__accountAsks`,
// how often the account was asked to open.
//
// As the live services do, a page that holds a session at the press makes
// no passkey (`signedInHere`). See session.ts for the test's sign-ins.

const params = new URLSearchParams(location.search)
const ms = (name: string, fallback: number) => {
  const value = Number(params.get(name))
  return Number.isFinite(value) && params.has(name) ? value : fallback
}
const wait = (time: number) => new Promise((r) => setTimeout(r, time))

/** ?offer=held: settled by the test. */
const offerLetGo =
  params.get('offer') === 'held'
    ? new Promise<void>((resolve) => {
        Object.assign(window, { __letOfferGo: resolve })
      })
    : null

let accountFailures = params.get('account') === 'fail-once' ? 1 : 0
let pendingOnce = 1
let giftFailures = params.get('gift') === 'network-once' ? 1 : 0
let accountFeeOnce = params.get('gift') === 'account-fee-once'
let prepareFailures = params.get('prepare') === 'offline' ? 1 : 0
let keyFailures = params.get('key') === 'fail-once' ? 1 : 0
let keyPending = params.get('key') === 'pending-once' ? 1 : 0
/** ?key=run-out|had-today|phones-today|paused: every ask for the key is
 * refused so. */
const keyRefusal = (
  ['run-out', 'had-today', 'phones-today', 'paused'] as const
).find((r) => r === params.get('key'))
/** ?key=sign-in-again: the first ask is refused for its session's age (a
 * key past its renewal window); the sheet then confirms with the account's
 * passkey (the fixture's stand-in signs the same reader in), and the next
 * ask registers the key. */
let keySignInAgain = params.get('key') === 'sign-in-again' ? 1 : 0
const renewalSignIn: Partial<NewcomerServices> =
  params.get('key') === 'sign-in-again'
    ? {
        accountPasskey: async () => 'fixture-credential',
        readySignIn: () => {},
        signInWithPasskey: async () => {
          await wait(ms('signInMs', 300))
          const w = window as unknown as { __renewalSignIns?: number }
          w.__renewalSignIns = (w.__renewalSignIns ?? 0) + 1
          return { account: 'fixture-credential', user: ACCOUNT }
        },
      }
    : {}

/** The system prompt of the passkey being made, while it is up. */
let prompt: AbortController | null = null

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))

/** What a DOMException from WebAuthn means for the sheet. */
function fromWebAuthn(error: unknown): NewcomerError {
  const name = (error as { name?: string })?.name
  if (name === 'NotAllowedError' || name === 'AbortError')
    return new NewcomerError('cancelled', error)
  if (name === 'InvalidStateError') return new NewcomerError('exists', error)
  if (name === 'NotSupportedError' || name === 'SecurityError')
    return new NewcomerError('unsupported', error)
  return new NewcomerError('failed', error)
}

/** `?key=live`: the live services ask for the key, as the product does,
 * joined with the real token getter and no bridge mounted. The page's
 * client is a stand-in that answers the account's reads (a new phone: no
 * key here, none listed); the key request itself goes over HTTP, where the
 * test answers as the deployment. */
let live: Promise<NewcomerServices> | null = null
const liveServicesHere = () =>
  (live ??= (async () => {
    const [
      { joinLiveServices, liveServices },
      { bridgeToken },
      { getFunctionName },
    ] = await Promise.all([
      import('../../../components/newcomer/live/services'),
      import('../../../components/newcomer/live/LiveBridge'),
      import('convex/server'),
    ])
    const convex = {
      url: 'https://newcomer-fixture.invalid',
      query: async (fn: unknown) => {
        const name = getFunctionName(fn as never)
        if (name === 'passkeys:myPasskey')
          return {
            backedUp: false,
            signer: null,
            account: {
              stage: 'setting-up',
              birth: null,
              contractId: null,
              keyScope: {
                network: 'Test SDF Network ; September 2015',
                contractId: READER_ADDRESS,
              },
            },
          } satisfies FunctionReturnType<typeof api.passkeys.myPasskey>
        if (name === 'balance:session') return { devices: [], ledger: null }
        return null
      },
      mutation: async () => ({}),
      action: async () => {
        throw new Error('A key request never goes through the page client.')
      },
    }
    joinLiveServices({ convex: convex as never, token: bridgeToken })
    return liveServices()
  })())
/** The reader's account address in the stand-in's answers (testnet). */
const READER_ADDRESS =
  'CAEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQTD2L'

export const fixtureServices: NewcomerServices = {
  support: () =>
    (params.get('support') as PasskeySupport | null) ?? detectSupport(),

  async prepare(onOffer, signedIn): Promise<Prepared> {
    await (offerLetGo ?? wait(ms('offerMs', 40)))
    const mode = (params.get('mode') ?? 'grant') as Prepared['mode']
    const gift = { cents: 500, display: '$5.00', short: '$5' }
    const perTip = gift
    if (mode === 'grant' && prepareFailures === 0)
      onOffer?.({ mode, gift, perTip })
    // Signed in: no registration is asked for, as in the live service.
    if (!signedIn) await wait(ms('prepareMs', 120))
    if (prepareFailures > 0) {
      prepareFailures -= 1
      throw new NewcomerError('network')
    }
    return {
      create: { challenge: random(32), handle: 'reader-7f3k' },
      mode,
      // ?keys=no: this browser cannot hold a key script cannot read.
      keys: params.get('keys') === 'no' ? ('no' as const) : ('yes' as const),
      gift,
      perTip,
    }
  },

  // XLM's price at the press, USD: the fixture's own figure.
  notePress: async () => 0.12,

  passkeyPrompt: {
    open: () => prompt !== null,
    cancel: () => prompt?.abort(),
  },

  createPasskey(prepared) {
    const { challenge, handle } = prepared as {
      challenge: Uint8Array
      handle: string
    }
    // Signed in here: no prompt, as the live ceremony refuses it.
    if (signedInHere()) return Promise.reject(new NewcomerError('signed-in'))
    // The system prompt, first: nothing awaited before it.
    const asked = new AbortController()
    prompt = asked
    return navigator.credentials
      .create({
        signal: asked.signal,
        publicKey: {
          challenge: challenge as BufferSource,
          rp: { name: 'Quilltip', id: location.hostname },
          user: {
            id: random(16) as BufferSource,
            name: handle,
            displayName: handle,
          },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: {
            residentKey: 'required',
            userVerification: 'required',
          },
          timeout: 60_000,
        },
      })
      .then(
        (credential) => {
          if (!credential) throw new NewcomerError('failed')
          if (params.get('create') === 'signed-in') {
            ;(
              window as unknown as { __sessionStored: () => void }
            ).__sessionStored()
            throw new NewcomerError('signed-in')
          }
          return { passkey: credential.id }
        },
        (error) => {
          throw fromWebAuthn(error)
        }
      )
      .finally(() => {
        prompt = null
      })
  },

  async openAccount() {
    // Counted, for the tests: each ask is one call to the server.
    const w = window as unknown as { __accountAsks?: number }
    w.__accountAsks = (w.__accountAsks ?? 0) + 1
    await wait(ms('openMs', 1200))
    if (params.get('account') === 'fail' || accountFailures > 0) {
      accountFailures -= 1
      throw new NewcomerError('network')
    }
    session.signIn()
    // The account the passkey step signed in, as the live services name it.
    return { account: 'fixture-reader', user: ACCOUNT }
  },

  async deviceKey() {
    return { publicKey: 'fixture-device-key', extractable: false }
  },

  async retryAccount() {
    return false
  },

  async grantGift() {
    // Counted, for the tests: each ask is one call to the server.
    const w = window as unknown as { __giftAsks?: number }
    w.__giftAsks = (w.__giftAsks ?? 0) + 1
    await wait(ms('giftMs', 1500))
    if (accountFeeOnce) {
      accountFeeOnce = false
      return { ok: false, reason: 'account-fee' }
    }
    const gift = params.get('gift') as
      | GiftRefusal
      | 'account-fee-once'
      | 'network-once'
      | 'pending-once'
      | null
    if (giftFailures > 0) {
      giftFailures -= 1
      throw new NewcomerError('network')
    }
    if (gift === 'connection-limit')
      return { ok: false, reason: gift, resetAt: Date.UTC(2026, 11, 22) }
    if (gift === 'network') throw new NewcomerError('network')
    if (gift === 'pending-once' && pendingOnce > 0) {
      pendingOnce -= 1
      return { ok: 'pending' as const }
    }
    if (
      gift &&
      gift !== 'network-once' &&
      gift !== 'pending-once' &&
      gift !== 'account-fee-once'
    )
      return { ok: false, reason: gift }
    session.fund(500)
    return { ok: true }
  },

  // Practice money on a new phone: the grantor's key, with no prompt.
  async registerGiftKey(input) {
    // Counted, for the tests: each ask is one call to the server.
    const w = window as unknown as { __keyAsks?: number; __keyAnswers?: number }
    w.__keyAsks = (w.__keyAsks ?? 0) + 1
    if (params.get('key') === 'live') {
      const answer = await (await liveServicesHere()).registerGiftKey(input)
      w.__keyAnswers = (w.__keyAnswers ?? 0) + 1
      if (answer.ok === true) session.keyGift()
      return answer
    }
    await wait(ms('keyMs', 600))
    w.__keyAnswers = (w.__keyAnswers ?? 0) + 1
    if (keyFailures > 0) {
      keyFailures -= 1
      return { ok: false as const, reason: 'network' as const }
    }
    if (keyRefusal) return { ok: false as const, reason: keyRefusal }
    if (keySignInAgain > 0) {
      keySignInAgain -= 1
      return { ok: false as const, reason: 'sign-in-again' as const }
    }
    if (keyPending > 0) {
      keyPending -= 1
      return { ok: 'pending' as const }
    }
    if (session.get().balanceCents === 0) return { ok: 'none' as const }
    session.keyGift()
    return { ok: true as const }
  },

  // This browser's practice key: none held, or held with its end.
  async giftKey() {
    await wait(ms('keyEndsMs', 50))
    const now = session.get()
    if (now.giftKey === 'none') return { held: false as const }
    return {
      held: true as const,
      endsAt:
        now.giftKey === 'ready' ? Date.now() + now.keyLeftMs : Date.now() - 1,
    }
  },

  account: () => (session.get().auth === 'signed-in' ? ACCOUNT : null),

  async forgetGiftKey() {
    session.forgetKey()
  },

  ...renewalSignIn,
}
