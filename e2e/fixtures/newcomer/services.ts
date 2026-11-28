import {
  NewcomerError,
  detectSupport,
  type GiftRefusal,
  type NewcomerServices,
  type PasskeySupport,
  type Prepared,
} from '../../../components/newcomer/services'
import { session } from './session'

// The services under the first-tip sheet, answering as the passkey
// account, the gift and the money layer will (shared notes:
// newcomer-sheet-interfaces.md), with times and refusals set by the
// address. The passkey and the second approval are the browser's own
// WebAuthn calls, so a virtual authenticator (or a test's stand-in for
// the system sheet) answers them and a test can count the prompts.
//
//   ?mode=       grant (default), two-step, none
//   ?support=    yes, in-app, no (default: what the browser says)
//   ?prepare=    offline: the sheet opens with no answer (then answers)
//   ?account=    fail, fail-once
//   ?gift=       run-out, had-today, paused, network, network-once,
//                pending-once (sent, confirmed on the second ask)
//   ?deposit=    fail-once (the two-step submit)
//   ?phone=      offline-once, fail-once (this phone's approval)
//   ?key=        fail-once, pending-once (the practice money's key on a
//                new phone, no prompt); ?keyMs= its wait
//   ?openMs= ?giftMs= ?depositMs= ?phoneMs=   waits, in ms

const params = new URLSearchParams(location.search)
const ms = (name: string, fallback: number) => {
  const value = Number(params.get(name))
  return Number.isFinite(value) && params.has(name) ? value : fallback
}
const wait = (time: number) => new Promise((r) => setTimeout(r, time))

let accountFailures = params.get('account') === 'fail-once' ? 1 : 0
let pendingOnce = 1
let giftFailures = params.get('gift') === 'network-once' ? 1 : 0
let depositFailures = params.get('deposit') === 'fail-once' ? 1 : 0
let prepareFailures = params.get('prepare') === 'offline' ? 1 : 0
let phoneOffline = 1
let phoneFailures = 1
let keyFailures = params.get('key') === 'fail-once' ? 1 : 0
let keyPending = params.get('key') === 'pending-once' ? 1 : 0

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

let credentialId: ArrayBuffer | null = null

export const fixtureServices: NewcomerServices = {
  support: () =>
    (params.get('support') as PasskeySupport | null) ?? detectSupport(),

  async prepare(): Promise<Prepared> {
    await wait(ms('prepareMs', 120))
    if (prepareFailures > 0) {
      prepareFailures -= 1
      throw new NewcomerError('network')
    }
    const mode = (params.get('mode') ?? 'grant') as Prepared['mode']
    return {
      create: { challenge: random(32), handle: 'reader-7f3k' },
      mode,
      gift: { cents: 500, display: '$5.00', short: '$5' },
      perTip: { cents: 500, display: '$5.00', short: '$5' },
    }
  },

  createPasskey(prepared) {
    const { challenge, handle } = prepared as {
      challenge: Uint8Array
      handle: string
    }
    // The system prompt, first: nothing awaited before it.
    return navigator.credentials
      .create({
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
          credentialId = (credential as PublicKeyCredential).rawId
          return { passkey: credential.id }
        },
        (error) => {
          throw fromWebAuthn(error)
        }
      )
  },

  async openAccount() {
    await wait(ms('openMs', 1200))
    if (params.get('account') === 'fail' || accountFailures > 0) {
      accountFailures -= 1
      throw new NewcomerError('network')
    }
    session.signIn()
    return { address: 'CFIXTUREREADER' }
  },

  async deviceKey() {
    return { publicKey: 'fixture-device-key', extractable: false }
  },

  async grantGift() {
    await wait(ms('giftMs', 1500))
    const gift = params.get('gift') as
      | GiftRefusal
      | 'network-once'
      | 'pending-once'
      | null
    if (giftFailures > 0) {
      giftFailures -= 1
      throw new NewcomerError('network')
    }
    if (gift === 'network') throw new NewcomerError('network')
    if (gift === 'pending-once' && pendingOnce > 0) {
      pendingOnce -= 1
      return { ok: 'pending' as const }
    }
    if (gift && gift !== 'network-once' && gift !== 'pending-once')
      return { ok: false, reason: gift }
    session.fund(500)
    return { ok: true }
  },

  async prepareDeposit() {
    await wait(ms('depositMs', 2500))
    return { request: 'fixture-open-session' }
  },

  approveDeposit() {
    return navigator.credentials
      .get({
        publicKey: {
          challenge: random(32) as BufferSource,
          rpId: location.hostname,
          allowCredentials: credentialId
            ? [{ type: 'public-key', id: credentialId }]
            : [],
          userVerification: 'required',
          timeout: 60_000,
        },
      })
      .then(
        () => ({ signed: 'fixture-signed' }),
        (error) => {
          throw fromWebAuthn(error)
        }
      )
  },

  // Practice money on a new phone: the grantor's key, with no prompt.
  async registerGiftKey() {
    await wait(ms('keyMs', 600))
    if (keyFailures > 0) {
      keyFailures -= 1
      return { ok: false as const, reason: 'network' as const }
    }
    if (keyPending > 0) {
      keyPending -= 1
      return { ok: 'pending' as const }
    }
    if (session.get().practiceCents === 0) return { ok: 'none' as const }
    session.keyGift()
    return { ok: true as const }
  },

  // This phone, with a prompt: money the reader added, or a renewal.
  async preparePhone(kind: 'own' | 'renew') {
    await wait(ms('phonePrepareMs', 150))
    if (params.get('phone') === 'offline-once' && phoneOffline > 0) {
      phoneOffline -= 1
      throw new NewcomerError('network')
    }
    return { request: kind }
  },

  approvePhone(prepared: { request: unknown }) {
    // The passkey this account already has (synced to this phone).
    return navigator.credentials
      .get({
        publicKey: {
          challenge: random(32) as BufferSource,
          rpId: location.hostname,
          userVerification: 'required',
          timeout: 60_000,
        },
      })
      .then(
        () => ({ signed: prepared.request }),
        (error) => {
          throw fromWebAuthn(error)
        }
      )
  },

  async submitPhone(signed: { signed: unknown }) {
    await wait(ms('phoneMs', 1200))
    if (params.get('phone') === 'fail-once' && phoneFailures > 0) {
      phoneFailures -= 1
      throw new NewcomerError('network')
    }
    if (signed.signed === 'own') session.approveOwn()
    else session.keyGift()
  },

  async submitDeposit() {
    await wait(ms('submitMs', 2000))
    if (depositFailures > 0) {
      depositFailures -= 1
      throw new NewcomerError('network')
    }
    session.fund(500)
  },
}
