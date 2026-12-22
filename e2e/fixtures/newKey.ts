import {
  SIGN_IN_GOOD_MS,
  askAgain,
  warmAgain,
} from '../../components/newcomer/practiceAgain'
import {
  NewcomerError,
  installNewcomerServices,
  type NewcomerServices,
} from '../../components/newcomer/services'
import { paymentsStore, type PaymentsState } from '../../lib/payments/store'
import { paymentsActions } from '../../lib/payments/storeActions'
import type { RefillAnswer, RefillAsk } from '../../lib/pocket/practiceRefill'

// Practice money again on a phone with no practice key of its own, for each
// fixture that draws its press: the app's own press
// (components/newcomer/practiceAgain.ts) and the app's own money store, over
// a stand-in for the passkey and for the server. The address picks:
//   ?new-key    on: the offer comes with a new key of this phone
//   ?signed-in= the session's own passkey sign-in: absent, none that counts,
//               so a press opens the prompt; `now`, a moment ago; `stale`,
//               the balance still says so and the server does not agree
//   ?challenge= what the prompt is made with: absent, here soon after it is
//               asked for; `slow`, not until `answerChallenge()`; `refused`,
//               the server gives none; `none`, no answer
//   ?prompt=    absent, approved; `slow`, open until `answerPrompt(end)`;
//               `closed`, closed by the reader each time; `closed-once`,
//               then approved; `lost`, approved, and the sign-in had no
//               answer; `system`, the browser's own prompt (on localhost,
//               for a passkey of this device)
//   ?figures=slow  a new session's figures are not here until
//               `answerFigures()`, as on a slow connection
// An approved prompt gives the page a new session of the same reader, as the
// app's does: the store clears its figures, and has them again a moment
// later. An ask with no sign-in of the last ten minutes is refused with
// SIGN_IN_AGAIN, as the server refuses it.
//
// `window.newKey` holds what happened and the calls above: `prompts`, one for
// each prompt opened, true where it opened inside a tap; `challenges`, how
// many were asked for; `asks`, the offer each ask with a new key was for.
//
// Whether a tap still counts is the fixture's own rule here: from the
// reader's own press or key until `endTap()`, or 5 s. The browser's own flag
// says nothing in these tests, since each look they take at the page renews
// it. Only `prompt=system` leaves that flag and the prompt to the browser.

const params = new URLSearchParams(location.search)
export const withNewKey = params.has('new-key')

export type PromptEnd = 'ok' | 'closed' | 'lost'
export type NewKeyLog = {
  prompts: boolean[]
  challenges: number
  asks: string[]
  answerChallenge(): void
  answerPrompt(end: PromptEnd): void
  answerFigures(): void
  /** The last press no longer lets a prompt open. */
  endTap(): void
}

const PASSKEY = 'fixture-credential'
/** As long as a tap counts in Chromium. */
const TAP_MS = 5_000
const wait = (ms: number) => new Promise<void>((go) => setTimeout(go, ms))

/** The browser's own passkey prompt, for a passkey of this device. */
const systemPrompt = (): Promise<PromptEnd> =>
  navigator.credentials
    .get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: location.hostname,
        userVerification: 'preferred',
      },
    })
    .then(
      () => 'ok',
      () => 'closed'
    )

export function setUpNewKey({
  reader,
  figures,
  give,
}: {
  reader: string
  /** The reader's figures, as the server has them now. */
  figures(signedInUntil: number | null): Partial<PaymentsState>
  /** The server's answer to an ask it takes. */
  give(refillFor: string): Promise<RefillAnswer>
}) {
  let sessions = 1
  let figuresHere = true
  const signedIn = params.get('signed-in')
  /** Until when the balance says this session's passkey sign-in counts. */
  let until = signedIn ? Date.now() + SIGN_IN_GOOD_MS : null
  /** The same, as the server checks it at an ask. */
  let serverUntil = signedIn === 'stale' ? 0 : (until ?? 0)

  let challenge: 'none' | 'here' = 'none'
  let coming: Promise<'here' | 'refused' | 'no-answer'> | null = null
  let answerChallenge = () => {}
  let answerPrompt = (_end: PromptEnd) => {}
  let answerFigures = () => {}
  let tapAt = -Infinity
  const log: NewKeyLog = {
    prompts: [],
    challenges: 0,
    asks: [],
    answerChallenge: () => answerChallenge(),
    answerPrompt: (end) => answerPrompt(end),
    answerFigures: () => answerFigures(),
    endTap: () => (tapAt = -Infinity),
  }
  Object.assign(window, { newKey: log })
  if (params.get('prompt') !== 'system') {
    for (const press of ['pointerup', 'keydown'])
      addEventListener(
        press,
        (event) => {
          if (event.isTrusted) tapAt = performance.now()
        },
        { capture: true }
      )
    Object.defineProperty(navigator, 'userActivation', {
      get: () => ({ isActive: performance.now() - tapAt < TAP_MS }),
    })
  }

  const pair = () => `${reader}|session${sessions}`
  /** The figures as they are now, once this session has them. */
  const show = () => {
    if (!figuresHere) return
    paymentsActions.claim(pair())
    paymentsStore.set(figures(until))
  }
  const newSession = () => {
    sessions += 1
    until = serverUntil = Date.now() + SIGN_IN_GOOD_MS
    figuresHere = false
    paymentsStore.readSession()
    const own = sessions
    const here =
      params.get('figures') === 'slow'
        ? new Promise<void>((go) => (answerFigures = go))
        : wait(300)
    void here.then(() => {
      if (own !== sessions) return
      figuresHere = true
      show()
    })
  }

  const askForChallenge = async () => {
    log.challenges += 1
    const kind = params.get('challenge')
    if (kind === 'slow') await new Promise<void>((go) => (answerChallenge = go))
    else await wait(40)
    if (kind === 'refused') return 'refused'
    if (kind === 'none') return 'no-answer'
    challenge = 'here'
    return 'here'
  }
  const ready = () =>
    challenge === 'here'
      ? Promise.resolve('here' as const)
      : (coming ??= askForChallenge().finally(() => (coming = null)))

  const openPrompt = async (): Promise<PromptEnd> => {
    const kind = params.get('prompt')
    if (kind === 'system') return systemPrompt()
    if (kind === 'slow')
      return new Promise((go) => {
        answerPrompt = go
      })
    await wait(150)
    if (kind === 'lost') return 'lost'
    return kind === 'closed' ||
      (kind === 'closed-once' && log.prompts.length === 1)
      ? 'closed'
      : 'ok'
  }

  const services: Partial<NewcomerServices> = {
    account: () => reader,
    accountPasskey: async () => PASSKEY,
    readySignIn: ready,
    restSignIn: () => {
      challenge = 'none'
    },
    signInWithPasskey: async () => {
      if (challenge !== 'here') {
        void ready()
        throw new NewcomerError('not-ready')
      }
      // One challenge opens one prompt.
      challenge = 'none'
      log.prompts.push(navigator.userActivation.isActive)
      const end = await openPrompt()
      if (end === 'closed') throw new NewcomerError('cancelled')
      if (end === 'lost') throw new NewcomerError('network')
      newSession()
      return { account: PASSKEY, user: reader }
    },
    giftAgain: async ({ refillFor }) => {
      log.asks.push(refillFor)
      if (Date.now() >= serverUntil) {
        await wait(150)
        return { ok: false, code: 'SIGN_IN_AGAIN' }
      }
      return give(refillFor)
    },
  }
  installNewcomerServices(services as NewcomerServices)
  paymentsStore.readSession = () => paymentsStore.setSession(pair())
  paymentsStore.set({ auth: 'signed-in' })
  paymentsStore.readSession()
  show()

  // The app's own page holds a client and a sign-in; the services installed
  // here need neither.
  const page = { convex: null as never, signIn: undefined }
  return {
    show,
    /** The ask the app makes: with a new key here, any other by `other`. */
    asking: (other: RefillAsk): RefillAsk =>
      Object.assign(
        (offer: Parameters<RefillAsk>[0]) =>
          offer.newKey ? askAgain(page, reader, offer) : other(offer),
        {
          warm: (offer: Parameters<RefillAsk>[0]) =>
            warmAgain(page, reader, offer),
        }
      ),
  }
}
