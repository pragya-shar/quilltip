'use client'

import dynamic from 'next/dynamic'
import type { SignInIntent } from '@/lib/auth/intent'
import type { FirstTipState } from '@/shell/firstTipState'
import { servicesInstalled } from '@/components/newcomer/services'
import { firstTip, firstTipUnderWay } from '@/shell/firstTip'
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
import { showToast } from '@/system/toast'
import type { ChosenLine } from './LineEngine'
import type { Asking, FirstTipBar } from './firstTipKit'
import FirstTipHandoff from './FirstTipHandoff'
import FirstTipView from './FirstTipView'
import { prepareReadSignIn } from './signInPress'

/**
 * The tip bar's half of a first tip once a press opened the sheet: loaded
 * with that press (or the signed-out bar's preload), never in the page's
 * first load. The hand-off and the view load with it, so nothing the bar
 * draws of a first tip waits for another file.
 */

/** The live services' hand-over from React, kept while a first tip is
 * under way on this bar: the sheet that mounted it closed at the passkey,
 * and the grant is signed in with the session's token after that. */
const LiveBridge = dynamic(
  () => import('@/components/newcomer/live/LiveBridge'),
  { ssr: false }
)

/** A line's place in the article, the same for the store's copy of it. */
const placeOf = (line: { startOffset: number; endOffset: number }) =>
  `${line.startOffset}-${line.endOffset}`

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
 */
export function pressReady(
  ready: Ready,
  asked: Parameters<typeof prepareReadSignIn>[0],
  passage: ChosenLine | null,
  hold: () => () => void,
  setAsking: (asking: Asking) => void
): boolean {
  if (asked.unasked) return false
  const { tip, toSignIn } = prepareReadSignIn(asked)
  if (!tip) return false
  if (underWay) {
    const at = Date.now()
    const same = at - underWay.last < SAME_PRESS_MS
    underWay.last = at
    // A later press while it waits for its challenge: the wait ends, and
    // nothing is sent.
    if (underWay.stop && !same) underWay.stop(true)
    // A double tap, or a held Enter: the same press. No sheet comes over
    // the passkey, unless nobody answers it (`Flow.pressNow`).
    else underWay.ready.current?.press(tip, { done: () => {} })
    return true
  }
  const mine: Ready = { current: ready.current }
  /** The press made ready for this tap only, let go once it has ended. */
  let own: ArmedFirstTip | null = null
  let release = () => {}
  const done = (end: PressEnd) => {
    if (underWay?.ready === mine) underWay = null
    release()
    // Made: held until the hand-off says the tip is opening, so the line
    // keeps the ink of this press.
    setAsking(
      end === 'made'
        ? end
        : end
          ? { line: passage, words: pressNotes[end] ?? words.createFailed }
          : false
    )
    if (end && end !== 'made') wordsInView()
    // Nothing else keeps it ready: this browser's one place goes back, and
    // the challenge stays. Once the flow has its press back (it ends first).
    void Promise.resolve().then(() => own?.disarm())
  }
  const details = {
    articleTitle: asked.article.title,
    ...(passage?.anchor ? { anchor: passage.anchor } : {}),
  }
  const press = () => !!mine.current?.press(tip, { ...details, done })
  const now = press()
  const entry = {
    bar: ready,
    ready: mine,
    last: Date.now(),
    stop: null as ((said: boolean) => void) | null,
  }
  let said = true
  underWay = entry
  pressedOn(passage)
  release = hold()
  setAsking(now || 'waiting')
  if (!now)
    void challengeAtPress(
      (stop) =>
        (entry.stop = (say) => {
          said = say
          stop()
        })
    ).then((here) => {
      entry.stop = null
      mine.current = own = here.armed
      if (here.stopped) {
        // Stopped by a later press or Escape: said as a closed passkey is,
        // for its line. Its bar gone with its page: nothing to say.
        done(said ? 'cancelled' : null)
        return
      }
      if (here.inTap && press()) {
        setAsking(true)
        return
      }
      done(null)
      // Another page by now: the press was for what is no longer here.
      if (here.left) return
      // Signed in meanwhile (another tab), and the page has read it: the bar
      // is that reader's now, and its button is theirs to press.
      if (paymentsStore.get().auth === 'signed-in' && !firstTipUnderWay())
        showToast({ title: words.signedIn })
      else if (!openFirstTip(tip, details)) toSignIn()
    })
  return true
}

/** How often a press that waits looks at which page is shown. */
export const PAGE_LOOK_MS = 100

/**
 * A press waits for its challenge, as long as the browser still counts the
 * tap (a passkey is asked for only inside one). `inTap`: it came in time;
 * else the sheet says the rest, and its own tap goes on. `left`: the page is
 * another one by now; the wait ends as it changes. `stopped`: a later press,
 * or Escape, ended the wait (`onStop` is given that end).
 */
async function challengeAtPress(onStop: (stop: () => void) => void): Promise<{
  armed: ArmedFirstTip | null
  inTap: boolean
  left: boolean
  stopped: boolean
}> {
  const page = location.pathname
  let mine: ArmedFirstTip | null = null
  let over = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let look: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((end) => {
    timer = setTimeout(end, HELD_PRESS_MS, false)
    onStop(() => {
      stopped = true
      end(false)
    })
    const looks = () => {
      if (location.pathname !== page) end(false)
      else look = setTimeout(looks, PAGE_LOOK_MS)
    }
    look = setTimeout(looks, PAGE_LOOK_MS)
  })
  const here = armFirstTip().then(async (armed) => {
    // The sheet has this press already.
    if (over) return (armed?.disarm(), false)
    mine = armed
    await armed?.ready
    return true
  })
  const inTime = await Promise.race([here, late]).catch(() => false)
  clearTimeout(timer)
  clearTimeout(look)
  over = true
  const left = location.pathname !== page
  return {
    armed: mine,
    left,
    stopped,
    inTap:
      !stopped &&
      !left &&
      inTime &&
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
  title: string,
  toSignIn: () => void,
  signedIn: Parameters<FirstTipBar['open']>[5]
): boolean {
  pressedOn(passage)
  // `pair`: taken, whatever the step answers (`pressHere`), and started only
  // for the reader at the tap: another one signed in by then starts nothing,
  // and the bar says nothing was sent.
  return typeof signedIn == 'object'
    ? pressHere(
        signedIn.pair,
        (reader) => bar.tipFromPracticeHere(intent, reader),
        toSignIn
      )
    : bar.openFirstTip(intent, {
        anchor: passage?.anchor ?? null,
        articleTitle: title,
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
 * reader who pressed (`pair`, the signed-in pair at the tap): when the step
 * would start, another pair signed in here starts nothing, and `missed`
 * says nothing was sent.
 */
export function pressHere(
  pair: string | null,
  start: (reader: string) => boolean,
  missed: () => void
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
    if (!pair || paymentsStore.get().session !== pair) {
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

/** What the bar draws and hands over, for the store's state now. */
export function barParts(
  newcomer: FirstTipState,
  onState: (state: FirstTipState) => void,
  held: boolean,
  /** A press here is being made ready: the live services join now. */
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
    opening: (article) =>
      newcomer.phase === 'opening' || newcomer.phase === 'ready' ? (
        <FirstTipView
          part="opening"
          newcomer={newcomer}
          article={article}
          passage={null}
          phase="idle"
          onSaid={() => {}}
        />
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
