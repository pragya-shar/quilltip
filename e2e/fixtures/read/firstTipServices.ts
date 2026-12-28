import {
  NewcomerError,
  detectSupport,
  installNewcomerServices,
  type GiftRefusal,
  type NewcomerServices,
  type Prepared,
} from '../../../components/newcomer/services'
import { firstTip } from '../../../shell/firstTip'
import { hearSavedTip } from '../../../shell/savedTip'

// `?firstTip=fixture` (a build with the first-tip path on, the wallet tip
// suite): the services under a newcomer's first tip, enough for its start
// and its press (components/newcomer/services.ts). The passkey is the
// browser's own WebAuthn call, so a test's stand-in for the system sheet
// answers it. After the passkey the account stays opening: the bar carries
// the tip from there, and these tests stop at that hand-off.
// `prepareMs=`: how long the passkey's challenge takes (default 120). A press
// on the bar waits 4 s for it; then the first-tip sheet opens.
//
// Counted for the tests: `window.__firstTip.prepares` (challenges asked
// for), `creates` (passkeys asked for) and `disposes` (challenges given
// back unused); `asked`: what the server was asked for after the press, in
// order (`account`: a closed account again; `gift`). `window.__firstTipNow()`
// reads the first tip the bar carries (shell/firstTip.ts): its phase and the
// line it sends.
//
// `&firstTipGift=<reason>`: each gift is refused for it. Else no gift gets an
// answer.
//
// `&firstTipMode=save`: the network costs too much for a first gift, so the
// start offers to save the tip, up to $1, for 7 days.
// `window.__hearSavedTip(answer)`: the server's word of the reader's saved
// tip (convex `savedTips.mine`), as a signed-in page hears it.
//
// `&firstTipCreate=signed-in`: the press is refused as signed in before
// the prompt, as the live passkey step refuses a page that holds a session.

declare global {
  interface Window {
    __firstTip?: {
      prepares: number
      creates: number
      disposes: number
      asked: string[]
    }
    __firstTipNow?: () => ReturnType<typeof firstTip.get>
    __hearSavedTip?: typeof hearSavedTip
  }
}
window.__hearSavedTip = hearSavedTip

const params = new URLSearchParams(location.search)
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
let prompt: AbortController | null = null

function fromWebAuthn(error: unknown): NewcomerError {
  const name = (error as { name?: string })?.name
  if (name === 'NotAllowedError' || name === 'AbortError')
    return new NewcomerError('cancelled', error)
  if (name === 'InvalidStateError') return new NewcomerError('exists', error)
  if (name === 'NotSupportedError' || name === 'SecurityError')
    return new NewcomerError('unsupported', error)
  return new NewcomerError('failed', error)
}

if (params.get('firstTip') === 'fixture') {
  const asked: string[] = []
  const counts = (window.__firstTip = {
    prepares: 0,
    creates: 0,
    disposes: 0,
    asked,
  })
  window.__firstTipNow = () => firstTip.get()
  const gift = { cents: 500, display: '$5.00', short: '$5' }
  const offer =
    params.get('firstTipMode') === 'save'
      ? {
          mode: 'save' as const,
          gift,
          perTip: { cents: 100, display: '$1.00', short: '$1' },
          days: 7,
        }
      : { mode: 'grant' as const, gift, perTip: gift }
  const services: NewcomerServices = {
    support: () => detectSupport(),
    async prepare(onOffer, signedIn): Promise<Prepared> {
      counts.prepares++
      await wait(40)
      onOffer?.(offer)
      // Signed in: no challenge is asked for, as in the live service.
      if (!signedIn) await wait(Number(params.get('prepareMs') ?? 120))
      return {
        create: { challenge: random(32), handle: 'reader-7f3k' },
        keys: 'yes',
        ...offer,
      }
    },
    dispose: () => {
      counts.disposes++
    },
    notePress: async () => 0.1,
    passkeyPrompt: {
      open: () => prompt !== null,
      cancel: () => prompt?.abort(),
    },
    createPasskey(prepared) {
      if (params.get('firstTipCreate') === 'signed-in')
        return Promise.reject(new NewcomerError('signed-in'))
      counts.creates++
      const { challenge, handle } = prepared as {
        challenge: Uint8Array
        handle: string
      }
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
    // The account stays opening: the tests stop at the bar's hand-off.
    openAccount: () => new Promise(() => {}),
    deviceKey: async () => ({
      publicKey: 'fixture-device-key',
      extractable: false,
    }),
    async retryAccount() {
      asked.push('account')
      await wait(300)
      return true
    },
    grantGift: async () => {
      asked.push('gift')
      const reason = params.get('firstTipGift') as GiftRefusal | null
      if (!reason) return new Promise(() => {})
      await wait(200)
      return { ok: false, reason }
    },
    // No answer comes: the tip stays being saved.
    saveFirstTip: () => new Promise(() => {}),
    registerGiftKey: async () => ({ ok: false, reason: 'network' }),
    giftKey: async () => ({ held: false }),
    account: () => null,
    forgetGiftKey: async () => {},
  }
  installNewcomerServices(services)
}
