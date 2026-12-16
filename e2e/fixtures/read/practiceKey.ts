import {
  installNewcomerServices,
  type GiftKeyResult,
  type NewcomerServices,
} from '../../../components/newcomer/services'
import { paymentsStore } from '../../../lib/payments/store'
import { setUpQuickTipsHere } from './payments'

// `?renew=` (a build with the first-tip path on, the read-renew suite): the
// signed-in passkey reader's key for their practice money on this phone,
// as the newcomer services answer for it (components/newcomer/services.ts).
// Each request is counted (`window.__keyAsks`) and answered after
// `?keyMs=` (600 by default):
//
//   ok              the key is registered: the device reads as ready
//   network         no answer: nothing registered
//   sign-in-again   past the renewal window: refused, then registered
//                   after the account's passkey confirms it
//   paused          practice money is paused: refused every time
//
// The fixture has no deployment, so no session token: the store reads the
// signed-in reader's pair from here.

const params = new URLSearchParams(location.search)
const renew = params.get('renew')
/** The signed-in reader of e2e/fixtures/read/convex-react.ts. */
const READER = 'u1'

if (renew) {
  const keyMs = Number(params.get('keyMs') ?? 600)
  let refuseOnce = renew === 'sign-in-again' ? 1 : 0
  const counts = window as unknown as { __keyAsks?: number }
  paymentsStore.readSession = () =>
    paymentsStore.setSession(`${READER}|fixture-session`)
  paymentsStore.readSession()
  const services: Partial<NewcomerServices> = {
    account: () => READER,
    // XLM's price at the press, USD.
    notePress: async () => 0.1,
    async registerGiftKey(): Promise<GiftKeyResult> {
      counts.__keyAsks = (counts.__keyAsks ?? 0) + 1
      await new Promise((resolve) => setTimeout(resolve, keyMs))
      if (renew === 'network') return { ok: false, reason: 'network' }
      if (renew === 'paused') return { ok: false, reason: 'paused' }
      if (refuseOnce > 0) {
        refuseOnce -= 1
        return { ok: false, reason: 'sign-in-again' }
      }
      setUpQuickTipsHere()
      return { ok: true }
    },
    giftKey: async () => ({ held: false }),
    forgetGiftKey: async () => {},
    accountPasskey: async () => 'fixture-credential',
    readySignIn: () => {},
  }
  installNewcomerServices(services as NewcomerServices)
}
