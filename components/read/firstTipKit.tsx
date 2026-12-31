'use client'

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import type { SignInIntent } from '@/lib/auth/intent'
import type { Money, PressFacts } from '@/lib/payments/types'
import { FIRST_TIP_RECORD } from '@/shell/earlyTipShared'
import { holdPressedLook } from '@/shell/sheets/pressedOpener'
import type { FirstTipState } from '@/shell/firstTipState'
import type { TipController } from '@/hooks/read/payments'
import type { ArmedFirstTip } from '@/shell/firstTipBar'
import type { ChosenLine } from './LineEngine'
import type { prepareReadSignIn } from './signInPress'
import type { IslandArticle } from './readModel'

/** A build with the first-tip path on (NEXT_PUBLIC_FIRST_TIP=passkey). */
const FIRST_TIP = process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'

/** How long a press waits for the first tip's code; then sign-in answers it. */
export const FIRST_TIP_LOAD_LIMIT_MS = 10_000

const IDLE: FirstTipState = { phase: 'idle' }

/** The keys that press the bar: their repeats, while a press waits, are
 * that press held. */
const PRESS_KEYS = new Set(['Enter', ' '])

/** This bar's press and its passkey: 'waiting' while the press waits for
 * its challenge; true while the passkey is asked for; 'made' until the
 * hand-off says the tip is opening; what to say, for the line it was made
 * on, when none was made. */
export type Asking =
  | boolean
  | 'waiting'
  | 'made'
  | { line: ChosenLine | null; words: string }

/** The bar's parts of a first tip, once loaded: a press reads them at once. */
let code: typeof import('./firstTipParts') | undefined

/** The first tip's code: the sheet's opener, and the bar's parts of it
 * (components/read/firstTipParts.tsx). Loaded by the press or the preload. */
const load = () =>
  Promise.all([
    import('@/shell/firstTipBar'),
    import('./firstTipParts').then((parts) => (code = parts)),
  ])

/** Until a press opened the sheet: the bar draws nothing of a first tip. */
const NONE: Pick<FirstTipBar, 'line' | 'sending' | 'opening' | 'handoff'> = {
  line: (shown) => shown,
  sending: () => null,
  opening: () => null,
  handoff: () => null,
}

/**
 * A newcomer's first tip, as the tip bar uses it. The bar passes its own
 * values in order (short to minify), so the page carries as little of the
 * first tip as it can.
 */
export type FirstTipBar = {
  /** A first tip is under way here: the bar is busy, and holds its line. */
  held: boolean
  /** The last press made no passkey: what to say, for its line. */
  stopped: { line: ChosenLine | null; words: string } | null
  /** The press waits for its challenge: what to say meanwhile. */
  waiting: string | null
  /** A first tip opening when the page was left (a reload): its practice
   * money may still land, so the bar offers no "Add money" yet. */
  giftOnWay: boolean
  /** A first tip left opening (a reload) made its account, signed in here,
   * and never asked its grant: the bar's press starts it signed in. */
  giftUnasked: boolean
  /** The line to hold and hand over: the store's tip's own while held. */
  line: (shown: ChosenLine | null) => ChosenLine | null
  /** While the bar sends a handed first tip: its words, kept until Sent. */
  sending: (state: { phase: string; amount?: Money }) => {
    phase: 'other'
    words: string
    amount: Money
    busy: boolean
    detail?: string
  } | null
  /** From the tap: the press drawn as pressed (and busy, for assistive
   * technology) until it is answered. */
  hold: (opener: Element | null) => () => void
  /**
   * The press on a chosen line, when it is ready: the system's passkey
   * sheet at once, with none of ours first. With no line, its passkey is
   * asked for now, and the press waits for it. Call it from the tap
   * handler, directly. False: `open` answers the press.
   */
  now: (
    asked: Parameters<typeof prepareReadSignIn>[0],
    passage: ChosenLine | null,
    opener: Element | null
  ) => boolean
  /** True when the first-tip sheet takes this press (it answers it). A press
   * with no price on its button has no intent yet, only what was `asked`: it
   * waits for the price, and the sheet states it. */
  open: (
    intent: SignInIntent | null,
    passage: ChosenLine | null,
    /** The article's title, and the writer's payee as the page shows it.
     * `madeAt`: when the button was pressed (`tookPress`). */
    article: { title: string; payTo: string | null; madeAt?: number },
    toSignIn: () => void,
    release: () => void,
    /** Signed in already: the grant, then the tip; no passkey. `pair`:
     * practice money covers the press and this phone has no key for it:
     * no sheet, its key step, then this tip (`pressHere`), only for the
     * reader at the press (the signed-in pair then); `toSignIn` answers when
     * the code does not load, or another reader is signed in by the time
     * the step would start, or the page is not on the `load` of the tap any
     * more (lib/payments/pageLoad.ts; none: nothing is sent). `press`: what
     * it was when it began, as `TipController.tip` takes it: an old press
     * sends nothing. */
    signedIn?:
      | boolean
      | { pair: string | null; load: string | undefined; press: PressFacts },
    asked?: Parameters<typeof prepareReadSignIn>[0]
  ) => boolean
  /** What the bar says of a press that has ended, for its line. */
  say: (asking: Asking) => void
  /** The bar dropped a press beside an earlier tip. That can be a first tip
   * that another tab began after this page was opened: this page learns of it
   * now, and asks for its end, so that presses are not dropped for ever. */
  look: () => void
  /** In the control's place while the account opens, and while the ready
   * tip waits for this bar's balance. */
  opening: (article: IslandArticle, noTips: boolean) => ReactNode
  /** The hand-off of a ready tip to the bar's controller (it draws
   * nothing), and the unsent note above the usual button, unless a receipt
   * shows (`peek`). */
  handoff: (
    article: IslandArticle,
    passage: ChosenLine | null,
    phase: string,
    checking: boolean,
    ready: boolean,
    tip: Pick<TipController, 'target' | 'amount' | 'setAmount'>,
    sendable: boolean,
    send: (
      line: ChosenLine | null,
      options: Parameters<TipController['tip']>[0]
    ) => void,
    onHanded: () => void,
    onSaid: Dispatch<SetStateAction<string>>,
    peek: boolean,
    /** Tipping is off on this bar: a tip not yet taken ends unsent. */
    off: boolean,
    /** The bar's tip was refused at its press's price (nothing signed). */
    priceStopped: boolean
  ) => ReactNode
}

/** The bar's half of a first tip. The article page passes it to the bar
 * (components/read/ArticleIsland.tsx); no other page imports it. Only the
 * state, the press's hold and the loading are here: the rest loads with the
 * press. */
/** Names shared with shell/firstTip.ts (GIFT_ON_WAY_*), kept here as text so
 * the page's first load carries none of the store. */
const ON_WAY_ATTR = 'data-gift-on-way'
const UNASKED_ATTR = 'data-gift-unasked'
const ON_WAY_EVENT = 'qt:gift-on-way'
const onWayNow = () => document.documentElement.hasAttribute(ON_WAY_ATTR)
const unaskedNow = () => document.documentElement.hasAttribute(UNASKED_ATTR)
const onWayChanges = (listener: () => void) => {
  window.addEventListener(ON_WAY_EVENT, listener)
  return () => window.removeEventListener(ON_WAY_EVENT, listener)
}
/** A first tip was opening when this browser last left a page. */
const startedBefore = () => {
  try {
    return window.localStorage.getItem(FIRST_TIP_RECORD) !== null
  } catch {
    return false
  }
}

/** From the tap: the press drawn as pressed, until it is answered. */
const hold = (opener: Element | null) => {
  const release = holdPressedLook(opener)
  opener?.setAttribute('aria-busy', 'true')
  return () => {
    release()
    opener?.removeAttribute('aria-busy')
  }
}

/** The kit's hook: is the reader signed out, and is a line chosen. */
export type UseFirstTipBar = (
  signedOut: boolean,
  chosen?: boolean
) => FirstTipBar

function useFirstTipBar(signedOut: boolean, chosen?: boolean): FirstTipBar {
  // The store's state, reported by the hand-off (mounted from the press).
  const [newcomer, setNewcomer] = useState(IDLE)
  const [parts, setParts] = useState<typeof import('./firstTipParts') | null>(
    null
  )
  const giftOnWay = useSyncExternalStore(onWayChanges, onWayNow, () => false)
  const giftUnasked = useSyncExternalStore(
    onWayChanges,
    unaskedNow,
    () => false
  )
  // The press this reader can make now, once it is ready; and whether the
  // system's passkey sheet is up for it.
  const ready = useRef<ArmedFirstTip | null>(null)
  const [arming, setArming] = useState(false)
  const [asking, setAsking] = useState<Asking>(false)
  const stopped = typeof asking == 'object' ? asking : null
  // The hand-off has said it: from here its state holds the line.
  useEffect(() => setAsking((now) => now !== 'made' && now), [newcomer])
  // A bar that goes (its page is left) ends its press's wait: nothing is
  // sent for a page no longer shown.
  useEffect(() => () => code?.stopWait(ready), [])
  // While the press waits for its challenge, Escape ends the wait with
  // nothing sent, and a held Enter or Space repeats that one press. Other
  // held keys (an arrow that scrolls) say nothing of a press.
  useEffect(() => {
    if (asking !== 'waiting') return
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') code?.stopWait()
      else if (event.repeat && PRESS_KEYS.has(event.key)) code?.heldKey()
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [asking])
  const held =
    (!stopped && !!asking) ||
    newcomer.phase === 'opening' ||
    newcomer.phase === 'ready' ||
    newcomer.phase === 'handed'
  // A signed-out reader may press: the first tip's code loads now, after
  // the page, so its press is answered at once. It draws nothing until then.
  // With a line chosen, the first tip's offer is asked for, and once the line
  // has stayed chosen its press is made ready (`keepReady`). Here, not in the
  // bar, so a page that loads this kit after it carries none of it.
  useEffect(() => {
    if (!signedOut) return
    let gone = false
    let letGo = () => {}
    load()
      .then(([bar, p]) => {
        if (gone) return
        const join = (on: boolean) => {
          if (on) setParts(() => p)
          setArming(on)
        }
        // With no line chosen, the first tip warms once the page is idle
        // and the reader reads on (`warmWhenIdle`): a press then asks only
        // for its challenge.
        letGo = chosen
          ? p.keepReady(bar, ready, join)
          : p.warmWhenIdle(bar, join)
      })
      .catch(() => {})
    return () => {
      gone = true
      letGo()
    }
  }, [signedOut, chosen])
  /** This bar draws its part of a first tip, once the code is here. */
  const join = (then?: (part: typeof import('./firstTipParts')) => void) =>
    load().then(
      ([, p]) => {
        setParts(() => p)
        then?.(p)
      },
      () => {}
    )
  // A first tip under way (the root says so: shell/figureHold.ts): this bar
  // takes its part, whatever press started it, so the tip is sent here or
  // its end is said here, on this article or another.
  useEffect(() => {
    // Or an end said on no bar (shell/firstTip.ts): said here, once.
    const root = document.documentElement
    // Or a first tip opening when the page was left (a reload): the store
    // says what became of it. Or one saved, not sent: also when the page
    // learns of it later (the store's event).
    const look = () => {
      if (
        root.hasAttribute('data-figure-held') ||
        root.hasAttribute('data-first-tip-end') ||
        root.hasAttribute('data-tip-saved') ||
        startedBefore()
      )
        join()
    }
    look()
    return onWayChanges(look)
  }, [])
  return {
    held,
    stopped,
    waiting: asking === 'waiting' ? (code?.waitWords ?? null) : null,
    giftOnWay,
    giftUnasked,
    ...(parts ? parts.barParts(newcomer, setNewcomer, held, arming) : NONE),
    hold,
    say: setAsking,
    look() {
      if (startedBefore()) join((p) => p.look())
    },
    now: (asked, passage, opener) =>
      !!code?.pressReady(
        ready,
        asked,
        passage,
        // Taken: from here the bar draws its part of it.
        () => (setParts(() => code!), hold(opener)),
        setAsking
      ),
    open(intent, passage, article, toSignIn, release, signedIn, asked) {
      // Answered once: by the sheet, or by sign-in when the first tip's
      // code failed or did not come within FIRST_TIP_LOAD_LIMIT_MS.
      let answered = false
      const answer = (opened: boolean, held?: boolean) => {
        if (answered) return
        answered = true
        clearTimeout(limit)
        if (!held) release()
        if (!opened) toSignIn()
      }
      const limit = setTimeout(answer, FIRST_TIP_LOAD_LIMIT_MS, false)
      // Put away meanwhile: brought back, the page opens and sends nothing
      // of this press. A press that would have sent says so (`toSignIn`).
      window.addEventListener(
        'pagehide',
        () => answer(typeof signedIn != 'object'),
        { once: true }
      )
      load()
        .then(([bar, p]) => {
          if (answered) return
          const opened = intent
            ? p.openPress(bar, intent, passage, article, toSignIn, signedIn)
            : p.pressReady(ready, asked!, passage, () => release, setAsking)
          if (opened) setParts(() => p)
          // A press that waits for its price holds its look itself.
          answer(opened, !intent)
        })
        .catch(() => answer(false))
      return true
    },
  }
}

/** The first-tip kit, for the article's tip bar; undefined with the path
 * off, so a build with it off carries none of this module's code. */
export const firstTipKit: { useBar: UseFirstTipBar } | undefined = FIRST_TIP
  ? { useBar: useFirstTipBar }
  : undefined
