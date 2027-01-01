'use client'

import dynamic from 'next/dynamic'
import type { SignInIntent } from '@/lib/auth/intent'
import { firstTipSaved, type FirstTipState } from '@/shell/firstTipState'
import { servicesInstalled } from '@/components/newcomer/services'
import { firstTip, firstTipUnderWay } from '@/shell/firstTip'
import { pageLoad } from '@/lib/payments/pageLoad'
import { paymentsStore } from '@/lib/payments/store'
import { withCrossTabLock } from '@/lib/browser/crossTabLock'
import { FLOW_LIMIT_MS, HELD_PRESS_MS } from '@/components/newcomer/flowLimit'
import { words } from '@/components/newcomer/words'
import type { PressEnd, StartNote } from '@/components/newcomer/flow'
import type { ArmedFirstTip } from '@/shell/firstTipBar'
import {
  armFirstTip,
  openFirstTip,
  practiceKeyLock,
  renewalHeldHere,
} from '@/shell/firstTipBar'
import { openSavedTip } from '@/shell/savedTip'
import { showToast } from '@/system/toast'
import { isPointerClick, pressedAt } from '@/system/pressGuard'
import type { ChosenLine } from './LineEngine'
import type { Asking, FirstTipBar } from './firstTipKit'
import FirstTipHandoff from './FirstTipHandoff'
import FirstTipView from './FirstTipView'
import { SavedTipBar } from './SavedTipBar'
import { prepareReadSignIn } from './signInPress'
import { api } from '@/convex/_generated/api'
import { convexHttp } from '@/components/newcomer/live/passkeyHttp'
import { money } from '@/lib/payments/money'
import type { Money } from '@/lib/payments/types'
import {
  defaultChoice,
  publicChoices,
  type PublicTerms,
} from '@/lib/payments/views'
import { NO_PRICE_YET } from './noPriceWords'

/**
 * The tip bar's half of a first tip once a press opened the sheet: loaded
 * with that press (or the signed-out bar's preload), never in the page's
 * first load. The hand-off and the view load with it, so nothing the bar
 * draws of a first tip waits for another file.
 */

/** The live services' hand-over from React, kept while a first tip is
 * under way on this bar: the sheet that mounted it closed at the passkey,
 * and the grant is signed in with the session's token after that. */
const loadBridge = () => import('@/components/newcomer/live/LiveBridge')
const LiveBridge = dynamic(loadBridge, { ssr: false })

/** A line's place in the article, the same for the store's copy of it. */
const placeOf = (
  line: Pick<ChosenLine, 'startOffset' | 'endOffset' | 'text'>
) => `${line.startOffset}-${line.endOffset}:${line.text}`

/** The lines first-tip presses were made on, by their place: the line held
 * and handed over is the one the store's tip names, whatever the page draws
 * meanwhile and whatever was pressed since. One bar per page. */
const lines = new Map<string, ChosenLine>()

/** The line the store's tip was pressed on, when this page pressed it. */
const lineOf = (state: FirstTipState) =>
  'passage' in state && state.passage
    ? lines.get(placeOf(state.passage))
    : undefined

export { prepareReadSignIn }

/** A first-tip press on this line. */
export function pressedOn(passage: ChosenLine | null) {
  if (passage) lines.set(placeOf(passage), passage)
}

/** How long a line stays chosen before its press is made ready: lines
 * passed over on the way to another ask the server for nothing. */
export const ARM_AFTER_MS = 400

/** The press this reader can make now, once it is ready. */
type Ready = { current: ArmedFirstTip | null }

/**
 * A signed-out reader chose a line: the first tip's offer is asked for now,
 * so a press opens the sheet on its start, not on a wait. Once the line has
 * stayed chosen, its press is made ready, only while the page is in sight:
 * one tab of a browser at a time can. Returns the end of it.
 */
export function keepReady(
  bar: Pick<
    typeof import('@/shell/firstTipBar'),
    'warmFirstTip' | 'armFirstTip'
  >,
  ready: Ready,
  onArming: (on: boolean) => void
): () => void {
  bar.warmFirstTip()
  warmServer()
  let timer: ReturnType<typeof setTimeout> | undefined
  let asked = 0
  const letGo = () => {
    asked += 1
    clearTimeout(timer)
    ready.current?.disarm()
    ready.current = null
  }
  const follow = () => {
    letGo()
    if (document.visibilityState === 'hidden') return
    const mine = asked
    timer = setTimeout(() => {
      onArming(true)
      bar
        .armFirstTip()
        .then((armed) => {
          if (mine === asked) ready.current = armed
          else armed?.disarm()
        })
        .catch(() => {})
    }, ARM_AFTER_MS)
  }
  follow()
  document.addEventListener('visibilitychange', follow)
  return () => {
    document.removeEventListener('visibilitychange', follow)
    letGo()
    onArming(false)
  }
}

/** Connections too slow to load code the reader may never use. */
const SLOW = new Set(['slow-2g', '2g'])

/** The browser asks to save data, or says its connection is slow. */
function sparing(): boolean {
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string }
    }
  ).connection
  return (
    !!connection &&
    (connection.saveData === true || SLOW.has(connection.effectiveType ?? ''))
  )
}

/** One warm-up of the server counts this long: none again on this page
 * before it has passed. */
export const WARM_AGAIN_MS = 3 * 60_000

let warmedAt: number | null = null

/** First-tip presses on this page so far. */
let presses = 0

/** Whether a warm-up would go out now. It measures nothing, so a sign asks
 * this before it looks at the page. */
function warmDue(): boolean {
  if (!process.env.NEXT_PUBLIC_CONVEX_URL || sparing()) return false
  return warmedAt === null || Date.now() - warmedAt >= WARM_AGAIN_MS
}

/**
 * Starts the server's processes ahead of a first tip: two warm-up calls at
 * once (`practice.warm`), so the gift ask and the account's deploy can each
 * find one started. On a sign that a signed-out reader is about to tip; it
 * spends no challenge and no rate budget, and reads nothing. Not again on
 * this page within WARM_AGAIN_MS; nothing with the browser saving data or
 * on a slow connection.
 *
 * One process may answer both calls, when none was up and both waited for
 * the same one to start. Then two more calls go out, once: that process
 * takes one of them, so the other starts a second. Never from a press
 * (`press`), or once one was made: its own deploy and gift ask are on their
 * way, and need two processes at once themselves. Nor for a page left, or
 * out of sight, or a reader signed in by then. The second pair starts the
 * WARM_AGAIN_MS anew, so no such span holds more than four calls.
 */
export function warmServer(press = false): void {
  if (press) presses += 1
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!url || !warmDue()) return
  warmedAt = Date.now()
  const call = () => convexHttp(url, 'action', api.practice.warm, {}, null)
  const two = () => Promise.all([call(), call()])
  const before = presses
  const page = location.pathname
  const stillDue = () =>
    !press &&
    presses === before &&
    location.pathname === page &&
    document.visibilityState !== 'hidden' &&
    paymentsStore.get().auth !== 'signed-in'
  two()
    .then(([one, other]) => {
      const mark = markOf(one)
      if (!mark || mark !== markOf(other) || !stillDue()) return
      warmedAt = Date.now()
      return two()
    })
    .catch(() => {})
}

/** The process that answered a warm-up; undefined from a server that does
 * not say. */
const markOf = (answer: unknown) =>
  (answer as { process?: string } | null)?.process

/** The tip bar, where a pointer or the focus is a sign of a press. */
const BAR = '.qt-read__dock'
/** The article: its end near, or its middle passed, is a sign too. */
const ARTICLE = '.qt-read__article'

/**
 * Whether the reader is near a press with no line chosen: the article's
 * end is within a screen below the view, or the view has passed the
 * article's middle.
 */
function nearPress(): boolean {
  const article = document.querySelector(ARTICLE)
  if (!article) return false
  const { top, bottom } = article.getBoundingClientRect()
  const view = window.innerHeight
  return bottom <= 2 * view || (top + bottom) / 2 <= view
}

/**
 * A signed-out reader sees the bar with no line chosen. Once the page has
 * loaded and the browser is idle, the first tip's code loads: files only,
 * nothing asked of the server. The bridge is loaded the way the bar draws it
 * (`loadBridge`), since the sheet's load of it can be another file. Once the
 * reader has scrolled a screen down, with the page in sight, the live
 * services join this tab and the offer's plain reads go out
 * (`warmFirstTip`): no challenge and no rate budget, so a press on the bar
 * waits only for its challenge. Nothing with the browser
 * saving data or on a slow connection. Returns the end of it.
 */
export function warmWhenIdle(
  bar: Pick<
    typeof import('@/shell/firstTipBar'),
    'warmFirstTip' | 'preloadFirstTip'
  >,
  onJoin: (on: boolean) => void
): () => void {
  if (sparing()) return () => {}
  let ended = false
  let joined = false
  let stopIdle = () => {}
  let frame: number | undefined
  const watch = (on: boolean) => {
    const how = on ? 'addEventListener' : 'removeEventListener'
    window[how]('scroll', join, { passive: true })
    document[how]('visibilitychange', join)
  }
  // A sign of a press warms the server (`warmServer`), as long as the bar
  // is here: again on a later sign, once a warm-up has run out. While one
  // counts, a sign looks at nothing; a scroll measures the article at most
  // once a frame.
  const quiet = () =>
    ended || document.visibilityState === 'hidden' || !warmDue()
  const sign = (event?: Event) => {
    if (quiet()) return
    if (event?.type === 'pointerover' || event?.type === 'focusin') {
      if (event.target instanceof Element && event.target.closest(BAR))
        warmServer()
      return
    }
    frame ??= requestAnimationFrame(() => {
      frame = undefined
      if (!quiet() && nearPress()) warmServer()
    })
  }
  const signs = (on: boolean) => {
    const how = on ? 'addEventListener' : 'removeEventListener'
    window[how]('scroll', sign, { passive: true })
    document[how]('pointerover', sign, { passive: true })
    document[how]('focusin', sign)
  }
  function join() {
    if (ended || joined || document.visibilityState === 'hidden') return
    if (window.scrollY < window.innerHeight) return
    joined = true
    watch(false)
    onJoin(true)
    bar.warmFirstTip()
  }
  const loaded = () => {
    if (ended) return
    const go = () => {
      if (ended) return
      bar.preloadFirstTip()
      loadBridge().catch(() => {})
      watch(true)
      join()
      signs(true)
      sign()
    }
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(go, { timeout: 2000 })
      stopIdle = () => cancelIdleCallback(id)
    } else {
      const id = setTimeout(go, 1)
      stopIdle = () => clearTimeout(id)
    }
  }
  if (document.readyState === 'complete') loaded()
  else window.addEventListener('load', loaded, { once: true })
  return () => {
    ended = true
    window.removeEventListener('load', loaded)
    stopIdle()
    watch(false)
    signs(false)
    if (joined) onJoin(false)
  }
}

/** What the bar says of a press that made no passkey. */
const pressNotes: Partial<Record<StartNote, string>> = {
  cancelled: words.cancelled,
  offline: words.offline,
}

/** In the page's flow (large text) what the bar says, over its button, may be
 * under the page's header: it comes out from it, once it is drawn. A pinned
 * bar is in view already. */
const wordsInView = () =>
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const said = document.querySelector(
        '.qt-read__dock[data-in-flow] .qt-read__who[data-said]'
      )
      const top = getComputedStyle(document.documentElement).scrollPaddingTop
      if (said && said.getBoundingClientRect().top < parseFloat(top))
        said.scrollIntoView()
    })
  )

/** Presses closer than this to the one before are one press: a double
 * tap, or the repeats of a held Enter. */
export const SAME_PRESS_MS = 400

/** Until when a pointer's click is the rest of the press the sheet took. */
let gestureOver = 0

/**
 * The sheet takes the press made at `at` (`pressedAt`). A double tap is two
 * presses, and the second lands on what came under the finger: the sheet's
 * own button, which asks for a passkey, or the page around the sheet, which
 * closes it. So the rest of that gesture does nothing, wherever it lands. A
 * key's click, and an assistive technology's, always work.
 */
function tookPress(at = Infinity) {
  if (at === Infinity) return
  gestureOver = at + SAME_PRESS_MS
  window.addEventListener('click', restOfPress, true)
}

function restOfPress(event: MouseEvent) {
  const at = pressedAt(event)
  if (at >= gestureOver)
    return window.removeEventListener('click', restOfPress, true)
  if (!isPointerClick(event, at)) return
  event.preventDefault()
  event.stopImmediatePropagation()
}

/** What the bar says while a press waits for its challenge: a later press,
 * or Escape, ends the wait with nothing sent. Short enough for one line on
 * a 360 px phone, so the bar keeps its height. */
export const waitWords = 'Getting ready. Press again to stop.'

/** The press here whose passkey is asked for now, until that ends: the bar
 * it was made on, when it was last pressed, and how its wait for a
 * challenge ends (null once there is none). A wait ends with its page: as
 * its bar goes (`stopWait`), or as the page shown changes. */
let underWay: {
  bar: Ready
  ready: Ready
  last: number
  /** `said`: the bar says it (a press, Escape); not when the bar goes. */
  stop: ((said: boolean) => void) | null
  /** The pressed looks held until it ends: its own, and every tap's since. */
  looks: (() => void)[]
} | null = null

/** Escape while a press waits for its challenge, or its bar goes with its
 * page (`bar`): the wait ends, and nothing is sent. */
export function stopWait(bar?: Ready) {
  if (!bar || underWay?.bar === bar) underWay?.stop?.(!bar)
}

/** A held key repeats its press: the same press, however long the key was
 * held before it repeated. */
export function heldKey() {
  if (underWay) underWay.last = Date.now()
}

/**
 * The press on the bar, from its tap: the system's passkey sheet at once,
 * with none of ours first (`FirstTipBar.now`). False: not ready.
 *
 * On a chosen line its challenge is mostly here already (`keepReady`). With
 * no line it is asked for at the press, not as the page opens: the server
 * gives a network a small number of them, and most readers of an article
 * never press. A press that is not ready (that first challenge, or the next
 * one after a closed passkey, is on its way) waits for it.
 *
 * A press on a button that stated no price (`asked.ceiling` null) waits the
 * same way for the price, asked for now. No passkey is asked for with it: the
 * reader has not seen the amount, so the sheet states it first.
 */
export function pressReady(
  ready: Ready,
  asked: Parameters<typeof prepareReadSignIn>[0],
  passage: ChosenLine | null,
  hold: () => () => void,
  setAsking: (asking: Asking) => void
): boolean {
  if (asked.unasked) return false
  const atPress = prepareReadSignIn(asked)
  const { tip } = atPress
  if (!tip && (asked.kind !== 'tip' || asked.ceiling)) return false
  warmServer(true)
  if (underWay) {
    const at = Date.now()
    const same = at - underWay.last < SAME_PRESS_MS
    underWay.last = at
    // Its look goes with the press's own: the button is drawn as pressed, and
    // is busy, until that ends, and not after.
    underWay.looks.push(hold())
    // A later press while it waits for its challenge: the wait ends, and
    // nothing is sent.
    if (underWay.stop && !same) underWay.stop(true)
    // A double tap, or a held Enter: the same press. No sheet comes over
    // the passkey, unless nobody answers it (`Flow.pressNow`).
    else if (tip) underWay.ready.current?.press(tip, { done: () => {} })
    return true
  }
  const mine: Ready = { current: ready.current }
  /** The press made ready for this tap only, let go once it has ended. */
  let own: ArmedFirstTip | null = null
  const looks: (() => void)[] = []
  const over = (asking: Asking) => {
    if (underWay?.ready === mine) underWay = null
    for (const letGo of looks.splice(0)) letGo()
    setAsking(asking)
    if (typeof asking == 'object') wordsInView()
    // Nothing else keeps it ready: this browser's one place goes back, and
    // the challenge stays. Once the flow has its press back (it ends first).
    void Promise.resolve().then(() => own?.disarm())
  }
  const done = (end: PressEnd) =>
    over(
      // Made: held until the hand-off says the tip is opening, so the line
      // keeps the ink of this press.
      end === 'made'
        ? end
        : end
          ? { line: passage, words: pressNotes[end] ?? words.createFailed }
          : false
    )
  const details = {
    articleTitle: asked.article.title,
    payTo: asked.article.writer.payTo,
    ...(passage?.anchor ? { anchor: passage.anchor } : {}),
  }
  const press = () => !!tip && !!mine.current?.press(tip, { ...details, done })
  const now = press()
  const entry = {
    bar: ready,
    ready: mine,
    last: Date.now(),
    stop: null as ((said: boolean) => void) | null,
    looks,
  }
  let said = true
  underWay = entry
  pressedOn(passage)
  looks.push(hold())
  setAsking(now || 'waiting')
  if (now) return true
  const onStop = (stop: () => void) =>
    (entry.stop = (say) => {
      said = say
      stop()
    })
  /** The wait is over with no passkey asked for: the sheet takes the press,
   * for this tip, or sign-in with the tip kept. `priced`: false when it
   * waited for a price and none came. */
  const answer = (
    here: Waited,
    { tip, toSignIn }: ReturnType<typeof prepareReadSignIn>,
    priced = true
  ) => {
    if (here.stopped) {
      // Stopped by a later press or Escape: said as a closed passkey is,
      // for its line. Its bar gone with its page: nothing to say.
      done(said ? 'cancelled' : null)
      return
    }
    // Signed in meanwhile (another tab), and the page has read it: the bar
    // is that reader's now, and its button is theirs to press.
    const theirs =
      paymentsStore.get().auth === 'signed-in' && !firstTipUnderWay()
    if (!priced && !here.left && !theirs) {
      over({ line: passage, words: NO_PRICE_YET })
      return
    }
    done(null)
    // Another page by now: the press was for what is no longer here.
    if (here.left) return
    if (theirs) return void showToast({ title: words.signedIn })
    tookPress(asked.madeAt)
    if (!openFirstTip(tip, details)) toSignIn()
  }
  if (tip)
    void challengeAtPress(onStop).then((here) => {
      entry.stop = null
      mine.current = own = here.armed
      if (here.inTap && press()) setAsking(true)
      else answer(here, atPress)
    })
  else
    void waitAtPress(priceNow(), onStop).then((here) => {
      entry.stop = null
      const { came } = here
      answer(here, prepareReadSignIn({ ...asked, ceiling: came }), !!came)
    })
  return true
}

/** The amount a tip button states before any choice, asked for now; null
 * when there is no price, or none that fits a tip. */
async function priceNow(): Promise<Money | null> {
  const terms = await convexHttp(
    process.env.NEXT_PUBLIC_CONVEX_URL ?? '',
    'query',
    api.balance.publicTipTerms,
    {},
    null,
    fetch,
    { timeoutMs: HELD_PRESS_MS }
  )
  const cents = defaultChoice(publicChoices(terms as PublicTerms))
  return cents === null ? null : money(cents)
}

/** How often a press that waits looks at which page is shown. */
export const PAGE_LOOK_MS = 100

/** How a press's wait ended. `left`: the page is another one by now; the
 * wait ends as it changes. `stopped`: a later press, or Escape, ended the
 * wait (`onStop` is given that end), or the page was put away: brought back,
 * it does nothing by itself. */
type Waited = { left: boolean; stopped: boolean }

/** A press waits for `what`, up to HELD_PRESS_MS. `came`: what it waited
 * for; null when it did not come, or the wait ended before it. */
async function waitAtPress<T>(
  what: Promise<T>,
  onStop: (stop: () => void) => void
): Promise<Waited & { came: T | null }> {
  const page = location.pathname
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let look: ReturnType<typeof setTimeout> | undefined
  let stay = () => {}
  const late = new Promise<null>((end) => {
    timer = setTimeout(end, HELD_PRESS_MS, null)
    const stop = () => {
      stopped = true
      end(null)
    }
    onStop(stop)
    stay = pageLoad.subscribe(stop)
    const looks = () => {
      if (location.pathname !== page) end(null)
      else look = setTimeout(looks, PAGE_LOOK_MS)
    }
    look = setTimeout(looks, PAGE_LOOK_MS)
  })
  const came = await Promise.race([what, late]).catch(() => null)
  stay()
  clearTimeout(timer)
  clearTimeout(look)
  return { came, stopped, left: location.pathname !== page }
}

/**
 * A press waits for its challenge, as long as the browser still counts the
 * tap (a passkey is asked for only inside one). `inTap`: it came in time;
 * else the sheet says the rest, and its own tap goes on.
 */
async function challengeAtPress(
  onStop: (stop: () => void) => void
): Promise<Waited & { armed: ArmedFirstTip | null; inTap: boolean }> {
  let mine: ArmedFirstTip | null = null
  let over = false
  const here = armFirstTip().then(async (armed) => {
    // The sheet has this press already.
    if (over) return (armed?.disarm(), false)
    mine = armed
    await armed?.ready
    return true
  })
  const { came, left, stopped } = await waitAtPress(here, onStop)
  over = true
  return {
    armed: mine,
    left,
    stopped,
    inTap:
      !stopped &&
      !left &&
      !!came &&
      paymentsStore.get().auth !== 'signed-in' &&
      (navigator.userActivation?.isActive ?? true),
  }
}

/** The press its code has come for (`FirstTipBar.open`): the first-tip sheet,
 * or, for practice money with no key here, the key step. False: sign-in
 * answers the press. */
export function openPress(
  bar: Pick<
    typeof import('@/shell/firstTipBar'),
    'openFirstTip' | 'tipFromPracticeHere'
  >,
  intent: SignInIntent,
  passage: ChosenLine | null,
  article: Parameters<FirstTipBar['open']>[2],
  toSignIn: () => void,
  signedIn: Parameters<FirstTipBar['open']>[5]
): boolean {
  // One is saved already (this press came before the bar said so): it is
  // shown, and nothing is asked for this press.
  if (firstTipSaved())
    return openSavedTip(intent.kind === 'tip' ? intent.articleId : null)
  pressedOn(passage)
  tookPress(article.madeAt)
  // The sheet takes this tap, and with it a press that still waits (its price
  // came to the button meanwhile): nothing opens a second time.
  underWay?.stop?.(false)
  if (!signedIn) warmServer(true)
  // `pair`: taken, whatever the step answers (`pressHere`), and started only
  // for the reader at the tap: another one signed in by then starts nothing,
  // and the bar says nothing was sent.
  return typeof signedIn == 'object'
    ? pressHere(
        signedIn.pair,
        (reader) => bar.tipFromPracticeHere(intent, reader, signedIn.press),
        toSignIn,
        signedIn.load
      )
    : bar.openFirstTip(intent, {
        anchor: passage?.anchor ?? null,
        articleTitle: article.title,
        payTo: article.payTo,
        ...(signedIn ? { signedIn: true } : {}),
      })
}

/** This tab's renewal press, from the press until its key step ends. */
let pressing = false

/**
 * A press that sends from practice money through this phone's key step
 * (`tipFromPracticeHere`), one at a time. In this tab a second press while
 * one is under way (a double tap, or a tap before "Sending" shows) is the
 * same press: nothing more. Across this browser's tabs, the reader's press
 * holds a lock until its key step ends: two key requests at once would
 * renew the same key twice (the server takes one; the other would be
 * refused, or registered as a new phone). It is the quiet renewal's lock
 * too (`practiceKeyLock`). The tab that finds it held by another tab asks
 * for nothing and sends nothing, and says so. Held by this tab's own quiet
 * renewal, the press goes on at once, and its key request waits for that
 * renewal's (`registerKey`), whose key answers the press too; the press
 * then holds the lock for the rest of its step. False from the step: a
 * first tip under way here, which this press leaves alone. Only for the
 * reader who pressed (`pair`, the signed-in pair at the tap), and on the
 * page load it was made on (`load`, taken at the tap, not here: the press
 * may have waited for its code or the key check): when the step would start,
 * another pair signed in here, or a page that was put away since, starts
 * nothing, and `missed` says nothing was sent.
 */
export function pressHere(
  pair: string | null,
  start: (reader: string) => boolean,
  missed: () => void,
  load: string | undefined
): true {
  if (pressing) return true
  pressing = true
  const reader = pair?.split('|')[0] ?? ''
  const name = practiceKeyLock(reader)
  // The press's key step, held until it ends (it has its own time limit),
  // and no longer than this reader stays signed in here.
  const step = () => {
    paymentsStore.readSession()
    // No one signed in at the tap (a draw from before a sign-out
    // elsewhere): the step starts for no one either.
    if (
      !pair ||
      paymentsStore.get().session !== pair ||
      pageLoad.mark() !== load
    ) {
      missed()
      return Promise.resolve()
    }
    const id = start(reader) ? firstTip.get() : null
    if (!id || id.phase !== 'opening') return Promise.resolve()
    return new Promise<void>((done) => {
      const end = () => {
        stopStep()
        stopSession()
        done()
      }
      const stopStep = firstTip.subscribe(() => {
        const now = firstTip.get()
        if (now.phase !== 'opening' || now.id !== id.id) end()
      })
      const stopSession = paymentsStore.subscribe(() => {
        if (paymentsStore.get().session?.split('|')[0] !== reader) end()
      })
    })
  }
  if (renewalHeldHere(reader)) {
    // A throw in the step ends the press like any other end.
    const running = new Promise<void>((resolve) => resolve(step())).catch(
      () => {}
    )
    // Taken when the renewal lets go, kept while the step runs; a step
    // that ended first lets go at once. A wait that ends changes nothing
    // in the step.
    const stop = new AbortController()
    const bound = setTimeout(() => stop.abort(), FLOW_LIMIT_MS)
    void withCrossTabLock(name, () => running, { signal: stop.signal })
      .catch(() => null)
      .finally(() => clearTimeout(bound))
    void running.finally(() => {
      pressing = false
    })
    return true
  }
  let ran = false
  void withCrossTabLock(
    name,
    () => {
      ran = true
      return step()
    },
    { ifAvailable: true }
  )
    .catch(() => null)
    .then((result) => {
      pressing = false
      if (ran) return
      showToast({
        title: 'Your tip was not sent.',
        ...(result && !result.ran && result.reason === 'held'
          ? {
              description:
                'This phone is getting ready to tip in another tab. Tap again in a moment.',
            }
          : {}),
      })
    })
  return true
}

/** A press was dropped beside an earlier tip (`FirstTipBar.look`). */
export const look = () => firstTip.look()

/** What the bar draws and hands over, for the store's state now. */
export function barParts(
  newcomer: FirstTipState,
  onState: (state: FirstTipState) => void,
  held: boolean,
  /** A press here is being made ready, or the first tip warmed
   * (`warmWhenIdle`): the live services join now. */
  arming: boolean
): Pick<FirstTipBar, 'line' | 'sending' | 'opening' | 'handoff'> {
  const tipLine = lineOf(newcomer)
  const own = (shown: ChosenLine | null) => (held && tipLine ? tipLine : shown)
  return {
    line: own,
    sending: (state) =>
      newcomer.phase === 'handed' &&
      newcomer.detail &&
      state.amount &&
      state.phase === 'sending'
        ? {
            phase: 'other',
            words: 'Sending',
            amount: state.amount,
            busy: true,
            detail: newcomer.detail,
          }
        : null,
    // And while the ready tip waits for this bar's balance (up to the
    // store's READY_WAIT_MS): never a still button, no words.
    // A saved tip is no tip under way: an article that takes no tips says so.
    opening: (article, noTips) =>
      newcomer.phase === 'opening' || newcomer.phase === 'ready' ? (
        <FirstTipView
          part="opening"
          newcomer={newcomer}
          article={article}
          passage={null}
          phase="idle"
          onSaid={() => {}}
        />
      ) : newcomer.phase === 'saved' && !noTips ? (
        <SavedTipBar saved={newcomer} article={article} />
      ) : null,
    handoff: (
      article,
      passage,
      phase,
      checking,
      ready,
      tip,
      sendable,
      send,
      onHanded,
      onSaid,
      peek,
      off,
      priceStopped
    ) => (
      <>
        {(held || arming) && !servicesInstalled() ? <LiveBridge /> : null}
        <FirstTipHandoff
          article={article}
          onState={onState}
          ready={ready}
          passage={passage}
          lineOf={lineOf}
          tip={tip}
          sendable={sendable}
          off={off}
          priceStopped={priceStopped}
          send={send}
          onHanded={onHanded}
          phase={phase}
          checking={checking}
          onSaid={onSaid}
        />
        {peek ? null : (
          <FirstTipView
            part="note"
            newcomer={newcomer}
            article={article}
            passage={passage}
            phase={phase}
            onSaid={onSaid}
          />
        )}
      </>
    ),
  }
}
