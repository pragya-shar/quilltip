import { holdFigures } from '@/lib/payments/sameReader'
import type { RefillAnswer, RefillOffer } from '@/lib/pocket/practiceRefill'
import { atTime } from '@/lib/scheduling/atTime'
import { giftMark } from './giftMark'
import type { LiveDeps } from './live/services'
import {
  newcomerServices,
  servicesInstalled,
  type NewcomerServices,
  type NewcomerError,
  type OpenedAccount,
} from './services'

/**
 * Practice money again on a phone whose own practice key cannot take it: the
 * press brings a new key of this phone for all of it (`practice.grantDaily`
 * with a device key). The server wants the reader's passkey for such a key,
 * from a sign-in of the last ten minutes, so the same press opens the
 * passkey's prompt first when there is none, and then asks. One prompt at
 * most, one ask at most, and never an ask without the press.
 *
 * A browser opens the prompt only inside a tap. So its challenge is asked
 * for while the press is drawn (`warmAgain`), and `askAgain` calls the
 * prompt before anything else. A press that comes before the challenge
 * waits for it only while that tap still counts; then it asks for nothing,
 * and the next one opens the prompt.
 */

/** What only React holds: the page's client and its one sign-in entry. */
type Page = Pick<LiveDeps, 'convex' | 'signIn'>

/** How long a passkey sign-in stands for a new key (`KEY_SESSION_MS`,
 * convex/lib/passkey/sessionCredential.ts). */
export const SIGN_IN_GOOD_MS = 10 * 60_000
/** The way of the ask itself: a sign-in this near its end counts as over. */
export const ASK_WAY_MS = 20_000
/** The challenge is asked for this long before a sign-in counts as over. */
const WARM_BEFORE_MS = 60_000
/** How often a press that waits looks whether its tap still counts, ms. */
const TAP_POLL_MS = 100

const NOT_ASKED = { ok: false, asked: false } as const

type Kit = { services: NewcomerServices; credential: string | null }

/** What this page knows of one reader's passkey. */
type Mine = {
  reader: string
  /** The services and the account's passkey, once read. */
  kit: Kit | null
  loading: Promise<Kit> | null
  /** This page's own passkey sign-in stands until then (this clock). */
  confirmedUntil: number
  /** The server asked for a sign-in: what it said before is out of date. */
  mustConfirm: boolean
  /** How many presses of it are drawn. */
  drawn: number
}
let mine: Mine | null = null

/** Forget what was read (tests). */
export function resetPracticeAgain() {
  mine = null
}

function known(page: Page, reader: string): Mine {
  if (mine?.reader !== reader)
    mine = {
      reader,
      kit: null,
      loading: null,
      confirmedUntil: 0,
      mustConfirm: false,
      drawn: 0,
    }
  void kitOf(page, mine).catch(() => {})
  return mine
}

/** The services joined to this page, and the account's own passkey. */
function kitOf(page: Page, me: Mine): Promise<Kit> {
  if (me.kit) return Promise.resolve(me.kit)
  const joined = servicesInstalled()
    ? Promise.resolve()
    : import('./live/services').then((m) => m.joinLiveServices(page))
  me.loading ??= Promise.all([newcomerServices(), joined])
    .then(async ([services]) => ({
      services,
      credential: (await services.accountPasskey?.()) ?? null,
    }))
    .then((kit) => {
      // An account whose passkey is not named yet is read again.
      if (kit.credential) me.kit = kit
      return kit
    })
    .finally(() => {
      me.loading = null
    })
  return me.loading
}

/** Until when (this clock) a press needs no prompt. */
const standsUntil = (me: Mine, offer: RefillOffer): number =>
  Math.max(
    me.confirmedUntil,
    me.mustConfirm ? 0 : (offer.newKey?.signedInUntil ?? 0)
  ) - ASK_WAY_MS

const tapCounts = () => navigator.userActivation?.isActive === true

/** `ready`, or null once the tap that waits for it no longer counts. */
function insideTap<T>(ready: Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    const poll = setInterval(() => {
      if (!tapCounts()) end(null)
    }, TAP_POLL_MS)
    const end = (value: T | null) => {
      clearInterval(poll)
      resolve(value)
    }
    ready.then(end, () => end(null))
    if (!tapCounts()) end(null)
  })
}

const prompt = ({ services, credential }: Kit): Promise<OpenedAccount> =>
  credential && services.signInWithPasskey
    ? services.signInWithPasskey({ passkey: { lost: credential } })
    : Promise.reject(new Error('no passkey'))

/** The passkey's sign-in, inside the tap. Whether it is this reader's. */
async function confirm(page: Page, me: Mine): Promise<boolean> {
  const opened = me.kit
    ? await prompt(me.kit).catch((error: NewcomerError) => {
        if (error?.kind === 'not-ready') return null
        throw error
      })
    : null
  if (opened) return opened.user === me.reader
  // No prompt opened: its challenge, or what it is made with, is on its way.
  const ready = await insideTap(
    kitOf(page, me).then(async (kit) => {
      if (!kit.credential) return null
      const here = await kit.services.readySignIn?.(kit.credential)
      return here === false ? null : kit
    })
  )
  if (!ready || !tapCounts()) return false
  return (await prompt(ready)).user === me.reader
}

/** One press of an offer that comes with a new key. Never rejects. */
export async function askAgain(
  page: Page,
  reader: string,
  offer: RefillOffer
): Promise<RefillAnswer> {
  const me = known(page, reader)
  let release = () => {}
  try {
    if (Date.now() >= standsUntil(me, offer)) {
      // The sign-in gives this page a new session of the same reader: what
      // they see stays in place until its figures are here.
      release = holdFigures(reader)
      if (!(await confirm(page, me))) return NOT_ASKED
      me.confirmedUntil = Date.now() + SIGN_IN_GOOD_MS
      me.mustConfirm = false
    }
    const { services } = await kitOf(page, me)
    const answer = await services.giftAgain?.({
      reader,
      refillFor: offer.refillFor,
    })
    if (!answer) return NOT_ASKED
    if (answer.ok) giftMark.set(reader)
    else if ('code' in answer && answer.code === 'SIGN_IN_AGAIN') {
      // The next press opens the prompt first, whatever the clocks say.
      me.mustConfirm = true
      me.confirmedUntil = 0
      ready(me)
    }
    return answer
  } catch {
    // The prompt was closed or could not open, or nothing could be read:
    // no ask left this page.
    return NOT_ASKED
  } finally {
    release()
  }
}

/** The challenge of the next prompt, so a press finds it here. */
function ready(me: Mine) {
  if (me.kit?.credential) void me.kit.services.readySignIn?.(me.kit.credential)
}

/**
 * While the press is drawn: reads what the prompt needs, and asks for its
 * challenge a minute before this session's sign-in counts as over, or now.
 * The passkey code renews a held challenge only on a page that is seen, so
 * it is looked at again when the page is shown. No prompt, and no ask for
 * money.
 */
export function warmAgain(
  page: Page,
  reader: string,
  offer: RefillOffer
): () => void {
  const me = known(page, reader)
  me.drawn += 1
  let ended = false
  let stop = () => {}
  const look = () => {
    stop()
    stop = atTime(standsUntil(me, offer) - WARM_BEFORE_MS, Date.now, () => {
      if (!ended && document.visibilityState !== 'hidden') ready(me)
    })
  }
  const again = () => {
    if (document.visibilityState === 'hidden' || ended) return
    void kitOf(page, me).then(
      () => !ended && look(),
      () => {}
    )
  }
  again()
  document.addEventListener('visibilitychange', again)
  return () => {
    ended = true
    stop()
    document.removeEventListener('visibilitychange', again)
    me.drawn -= 1
    // Nobody can press for it: its challenge is not renewed. Looked at after
    // this change is drawn, which may draw another press of it.
    queueMicrotask(() => {
      if (me.drawn === 0 && me.kit?.credential)
        me.kit.services.restSignIn?.(me.kit.credential)
    })
  }
}
