import {
  installNewcomerServices,
  NewcomerError,
  type CreatedPasskey,
  type GiftResult,
  type NewcomerFailure,
  type NewcomerServices,
  type Prepared,
} from '../../../components/newcomer/services'
import { PROMPT_SEEN_MS } from '../../../lib/passkey/promptWait'
import { signInFixture } from './convex-react'
import { signInHere } from './payments'

// `?pay=signed-out&cold=1` (a build with the first-tip path on): a signed-out
// reader's first tip on the real tip bar, up to its receipt. The system's
// passkey sheet is the spec's to answer:
//
//   passkey.asked          how many times it was asked for
//   passkey.inTap          whether each ask was made inside the tap's click
//   passkey.active         whether the browser still counted a tap at each ask
//   passkey.make()         the passkey is made
//   passkey.stop(reason)   it stops: 'cancelled', 'exists', 'failed', ...
//
//   ?gift=none             no practice money now
//   ?gift=save             the network costs too much for a first gift: a tip
//                          of up to $1 can be saved, for 7 days
//     &save=closed         and then it is not saved (`passkey.saved` holds
//                          each tip asked for)
//   ?giftRow=first         the server makes the tip's row with the gift, and
//                          the page reads it before the gift's reply (with
//                          `recent=own`: the reader's recent tips are read)
//   ?prepareMs=  ?openMs=  ?giftMs=  ?saveMs=   waits, in ms
//   ?laterMs=              the same wait, for every offer after the first
//   ?nextMs=               how long the next challenge takes once a prompt,
//                          which uses its own, has ended (else none is waited
//                          for)
//   ?refuseFrom=           from this ask on (1 is the first), the browser
//                          refuses the passkey at once and draws nothing (as
//                          Safari does on a page it does not count as
//                          focused); said as the live services say it

const params = new URLSearchParams(location.search)
const wait = (name: string, fallback: number) =>
  new Promise((done) => setTimeout(done, Number(params.get(name) ?? fallback)))

if (params.get('cold')) {
  let answer: {
    made: (made: CreatedPasskey) => void
    stopped: (error: NewcomerError) => void
  } | null = null
  let next: Promise<unknown> | null = null
  const askNext = () => {
    const asked = wait('nextMs', 0).then(() => {
      if (next === asked) next = null
    })
    next = asked
  }
  let tapping = false
  // From the click's first listener to its last, with nothing awaited.
  addEventListener('click', () => void (tapping = true), true)
  addEventListener('click', () => void (tapping = false))
  const passkey = {
    prepared: 0,
    asked: 0,
    inTap: [] as boolean[],
    active: [] as boolean[],
    saved: [] as unknown[],
    make: () => answer?.made({ passkey: 'fixture-passkey' }),
    stop: (reason: NewcomerFailure) =>
      answer?.stopped(new NewcomerError(reason)),
  }
  Object.assign(window, { passkey })
  const five = { cents: 500, display: '$5.00', short: '$5' }
  const one = { cents: 100, display: '$1.00', short: '$1' }
  const services: Partial<NewcomerServices> = {
    support: () => 'yes',
    async prepare(): Promise<Prepared> {
      passkey.prepared += 1
      const later = passkey.prepared > 1 && params.has('laterMs')
      await wait(later ? 'laterMs' : 'prepareMs', 60)
      const gift = params.get('gift')
      return {
        create: 'fixture-challenge',
        mode: gift === 'none' || gift === 'save' ? gift : 'grant',
        gift: five,
        perTip: gift === 'save' ? one : five,
        ...(gift === 'save' ? { days: 7 } : {}),
        keys: 'yes',
      }
    },
    notePress: async () => 0.1,
    // Up until the spec answers it.
    passkeyPrompt: {
      open: () => answer !== null,
      cancel: () => passkey.stop('cancelled'),
    },
    nextChallenge: () => next,
    createPasskey: () => {
      passkey.asked += 1
      passkey.inTap.push(tapping)
      passkey.active.push(navigator.userActivation?.isActive ?? true)
      if (passkey.asked >= Number(params.get('refuseFrom') ?? Infinity))
        return new Promise((_, refused) =>
          setTimeout(refused, PROMPT_SEEN_MS, new NewcomerError('cancelled'))
        )
      return new Promise((made, stopped) => {
        answer = {
          made,
          stopped: (error) => {
            if (params.has('nextMs')) askNext()
            stopped(error)
          },
        }
      })
    },
    async openAccount() {
      await wait('openMs', 300)
      signInFixture()
      return { account: 'fixture-passkey', user: 'u1' }
    },
    deviceKey: async () => ({ publicKey: 'fixture-key', extractable: false }),
    async grantGift({ tip }): Promise<GiftResult> {
      await wait('giftMs', 300)
      signInHere(500)
      if (tip && params.get('giftRow') === 'first') {
        const { requestId, articleId, amountCents, highlight } = tip
        const { recent } = window as unknown as {
          recent: { add: (row: unknown) => void }
        }
        recent.add({
          requestId,
          articleId,
          amountCents,
          state: 'pending',
          passage: highlight && {
            text: highlight.text,
            startOffset: highlight.startOffset,
            endOffset: highlight.endOffset,
          },
        })
        await wait('rowMs', 400)
      }
      return { ok: true }
    },
    async saveFirstTip({ tip }) {
      passkey.saved.push(tip)
      // The account is there and signed in, with no money in it.
      signInHere(0)
      await wait('saveMs', 400)
      return params.get('save') === 'closed'
        ? { ok: false, reason: 'save-closed' }
        : { ok: true, endsAt: Date.now() + 7 * 24 * 3600_000 }
    },
    giftKey: async () => ({ held: false }),
    registerGiftKey: async () => ({ ok: true }),
    forgetGiftKey: async () => {},
    account: () => null,
  }
  installNewcomerServices(services as NewcomerServices)
}
