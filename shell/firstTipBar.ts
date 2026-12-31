import type { SignInIntent } from '@/lib/auth/intent'
import { paymentsStore } from '@/lib/payments/store'
import type { PressFacts } from '@/lib/payments/types'
import {
  FIRST_TIP_SHEET,
  firstTip,
  firstTipUnderWay,
  firstTipWriter,
} from './firstTip'
import { firstTipTitle } from '@/components/newcomer/title'
import type { Flow, PressEnd } from '@/components/newcomer/flow'
import { knownSheet, sheetStack } from './sheetStack'
import { SheetLayerPart } from './sheetLayerPart'
import { preloadSheet } from './sheets/loadSheet'
import { crossTabLockName, withCrossTabLock } from '@/lib/browser/crossTabLock'

/**
 * What the tip bar calls for a newcomer's first tip and for practice money
 * on a phone (the store is ./firstTip). Only a page with a tip bar loads
 * this module.
 */

type FirstTipOptions = {
  signedIn?: boolean
  anchor?: string | null
  /** The article's title, so the sheet can name this tip later. */
  articleTitle?: string
  /** The writer's payee as the page shows it: a first tip held ahead is
   * signed only for it. */
  payTo?: string | null
}

type TakeStart = (
  intent: Extract<SignInIntent, { kind: 'tip' }>,
  options: FirstTipOptions
) => void

let startHere: TakeStart | null = null

/**
 * Whether a signed-out tip press can start a first tip with a passkey now:
 * the path is on, its sheet is known, and no first tip is under way.
 */
export function firstTipStartable(): boolean {
  return (
    firstTip.enabled() && knownSheet(FIRST_TIP_SHEET) && !firstTipUnderWay()
  )
}

/**
 * The next signed-out first-tip opening is shown by the caller instead of
 * the first-tip sheet: the wallet tip sheet's "No wallet yet" shows the
 * start in place, so one press there makes the passkey. Taken once; the
 * returned function lets it go if no opening came.
 */
export function startFirstTipHere(take: TakeStart): () => void {
  startHere = take
  return () => {
    if (startHere === take) startHere = null
  }
}

/**
 * Opens the first-tip sheet for a signed-out tip press, or for a signed-in
 * passkey reader whose practice money never started (`signedIn`: the same
 * start, no passkey; its press asks for the gift). Returns false when the
 * passkey path is off or the intent is not a tip: the caller then opens
 * sign-in, exactly as before.
 */
export function openFirstTip(
  intent: SignInIntent | null | undefined,
  options: FirstTipOptions = {}
): boolean {
  if (!firstTip.enabled() || !intent || intent.kind !== 'tip') return false
  if (!knownSheet(FIRST_TIP_SHEET)) return false
  // A sheet that shows the first tip's start itself takes this opening.
  const take = startHere
  if (take && !options.signedIn) {
    startHere = null
    take(intent, options)
    return true
  }
  const title = firstTipTitle(intent)
  return sheetStack.open(FIRST_TIP_SHEET, {
    intent,
    title,
    ...(options.signedIn ? { signedIn: true } : {}),
    // The line's own anchor (`s-{p}-{k}`), so a link opens on this line.
    ...(options.anchor ? { anchor: options.anchor } : {}),
    ...(options.articleTitle ? { articleTitle: options.articleTitle } : {}),
    ...(options.payTo ? { payTo: options.payTo } : {}),
  })
}

export { useFirstTip } from './firstTipState'

/**
 * The first tip's code, ahead of a press, with nothing asked of the
 * server: the sheet and its layer, the page's flow and the live services
 * (made, not joined). A failure is loaded again by the press.
 */
export function preloadFirstTip(): void {
  if (!firstTip.enabled() || firstTipUnderWay()) return
  SheetLayerPart.preload()
  void preloadSheet(FIRST_TIP_SHEET)?.catch(() => {})
  Promise.all([
    import('@/components/newcomer/services'),
    import('@/components/newcomer/pageFlow'),
  ])
    .then(([services]) => services.newcomerServices())
    .catch(() => {})
}

/**
 * A signed-out reader chose a line: the first tip's code loads, and the
 * page's flow asks for its offer (components/newcomer/flow.ts `warm`; the
 * reads wait for the live services to join this tab). Plain reads only:
 * no challenge is asked for until a press opens the sheet. Nothing is
 * drawn; a failure is read again by the sheet.
 */
export function warmFirstTip(): void {
  if (!firstTip.enabled() || firstTipUnderWay()) return
  Promise.all([
    import('@/components/newcomer/services'),
    import('@/components/newcomer/pageFlow'),
  ])
    .then(([services, page]) =>
      services.newcomerServices().then((live) => page.pageFlow(live).warm())
    )
    .catch(() => {})
}

/**
 * A signed-out reader chose a line and stayed on it, or pressed with none
 * chosen: the flow asks for its
 * offer and its passkey challenge now, with no sheet, so the press on the
 * bar is the system's passkey sheet (components/newcomer/flow.ts `arm`).
 * Answers with the flow's press and the way to let it go; null with the
 * path off or a first tip under way.
 */
export async function armFirstTip(): Promise<ArmedFirstTip | null> {
  if (!firstTip.enabled() || firstTipUnderWay()) return null
  const [services, page] = await Promise.all([
    import('@/components/newcomer/services'),
    import('@/components/newcomer/pageFlow'),
  ])
  return armedOn(page.pageFlow(await services.newcomerServices()))
}

/** This flow's press, kept ready until this caller lets it go. */
export function armedOn(
  flow: Pick<Flow, 'arm' | 'pressNow' | 'disarm'>
): ArmedFirstTip {
  const mine = {}
  return {
    ready: flow.arm(mine),
    press: (intent, options) =>
      intent.kind === 'tip' &&
      !firstTipUnderWay() &&
      flow.pressNow(intent, options),
    disarm: () => flow.disarm(mine),
  }
}

export type ArmedFirstTip = {
  /** The challenge is here, or there is none to wait for. */
  ready: Promise<void>
  /** From the tap handler, directly. True: the passkey sheet is up, and
   * `done` runs when it ends, with how. False: the first-tip sheet
   * answers. */
  press(
    intent: SignInIntent,
    options: {
      articleTitle?: string
      anchor?: string
      payTo?: string | null
      done: (end: PressEnd) => void
    }
  ): boolean
  disarm(): void
}

let practiceRuns = 0

/**
 * A signed-in reader's tip press on a phone without the practice money's
 * key, while practice money covers the tip: no sheet and no prompt. The
 * bar shows "Sending $1" at once (`opening`); the newcomer package asks
 * the server for this browser's key, then hands the bar exactly this tip
 * (`ready`), or ends in `refused`. False when the path is off, the intent
 * is not a tip, or a first tip is already under way: the bar then sends
 * nothing from this press.
 */
export function tipFromPracticeHere(
  intent: SignInIntent | null | undefined,
  /** The reader who pressed, as the bar read it at the tap; else read now. */
  reader?: string,
  /** What the press was when it began; else one of now, with no number. */
  press: PressFacts = {
    ...{ at: Date.now(), steady: performance.now() },
    ...{ seenRevision: null, waited: true },
  }
): boolean {
  if (!firstTip.enabled() || !intent || intent.kind !== 'tip') return false
  // A first tip under way is never replaced: this press sends nothing.
  if (firstTipUnderWay()) return false
  const id = `practice-here-${++practiceRuns}`
  firstTipWriter.set({
    phase: 'opening',
    id,
    articleId: intent.articleId,
    passage: intent.passage,
    amount: intent.amount,
    detail: '',
  })
  // The reader who pressed: the bar sends only from them.
  paymentsStore.readSession()
  const user = reader ?? paymentsStore.get().session?.split('|')[0] ?? null
  const refuse = () => {
    const now = firstTip.get()
    if (now.phase !== 'opening' || now.id !== id) return
    firstTipWriter.set({ phase: 'refused', id, articleId: intent.articleId })
  }
  Promise.all([
    import('@/components/newcomer/practiceHere'),
    import('@/components/newcomer/services'),
  ])
    .then(([here, services]) =>
      services
        .newcomerServices()
        .then((live) =>
          here.tipFromPracticeHere(intent, live, { id, user, press })
        )
    )
    .catch(refuse)
  return true
}

/** The last quiet renewal of each reader (the session pair), so readers
 * taking turns on one page never reset each other's wait: A, then B, then
 * A again waits A's own ten minutes. Bounded: the oldest goes first. */
const renewals = new Map<string, { renewing: boolean; at: number }>()
/** How many readers' last renewals are kept. */
export const RENEWALS_KEPT = 8
/** One quiet renewal at most this often for each reader, however often it
 * is asked. */
export const RENEW_EVERY_MS = 10 * 60_000

/**
 * Practice money's key on this phone, kept live out of sight. Call it when
 * the app opens for a signed-in reader and when Balance is read. If this
 * browser had the key and it has ended or ends within a day, the newcomer
 * package asks the server for a new one in the background: no sheet, no
 * prompt, no words. A refusal changes nothing now; the next press finds
 * it. A phone that never had the key is left to the sign-in and the press,
 * which say so once.
 */
export function renewPracticeKeyQuietly(
  now = Date.now(),
  /** The session pair the caller asks for (`<userId>|<sessionId>`). When
   * the token names another pair by now, nothing is asked. */
  forSession?: string
): void {
  if (!firstTip.enabled()) return
  paymentsStore.readSession()
  const session = paymentsStore.get().session ?? ''
  if (forSession !== undefined && session !== forSession) return
  const last = renewals.get(session)
  if (last && (last.renewing || now - last.at < RENEW_EVERY_MS)) return
  const mine = { renewing: true, at: now }
  // Kept newest last; the oldest reader's entry goes when there are too
  // many.
  renewals.delete(session)
  renewals.set(session, mine)
  while (renewals.size > RENEWALS_KEPT)
    renewals.delete(renewals.keys().next().value as string)
  // The reader this renewal is for, read once with the throttle's session:
  // every later step is for them.
  const reader = session.split('|')[0] || null
  const renew = () =>
    Promise.all([
      import('@/components/newcomer/practiceHere'),
      import('@/components/newcomer/services'),
    ]).then(([here, services]) =>
      services
        .newcomerServices()
        .then((live) => here.renewQuietly(live, undefined, reader))
    )
  // One tab at a time for this reader, and at most once in RENEW_EVERY_MS
  // across this browser's tabs: the last start is read and written under
  // the lock. A tab that finds another tab's renewal under way skips, and
  // keeps no wait of its own, so a later call here may run.
  void withCrossTabLock(
    practiceKeyLock(reader ?? ''),
    async () => {
      renewingHere.add(reader ?? '')
      try {
        await renewHeld()
      } finally {
        renewingHere.delete(reader ?? '')
      }
    },
    { ifAvailable: true }
  )
    .then((result) => {
      if (!result.ran && result.reason === 'held')
        if (renewals.get(session) === mine) renewals.delete(session)
    })
    .catch(() => {
      // Nothing to say: the press is the fallback.
    })
    .finally(() => {
      mine.renewing = false
    })
  async function renewHeld() {
    const started = lastStart(reader)
    // Another tab's start within RENEW_EVERY_MS stands for this one,
    // here too.
    if (started !== null && started <= now && now - started < RENEW_EVERY_MS) {
      mine.at = started
      return
    }
    noteStart(reader, now)
    await renew()
  }
}

/**
 * The one lock, across this browser's tabs, for anything that asks the
 * server for a reader's practice key here: a quiet renewal and a press's
 * key step exclude each other, so two requests never renew the same key.
 */
export const practiceKeyLock = (reader: string) =>
  crossTabLockName('practice-renewal', reader)

/** The readers whose quiet renewal runs in this tab, holding their lock. */
const renewingHere = new Set<string>()

/** Whether this tab's own quiet renewal holds the reader's lock now: a
 * press here waits for it (its key request answers the press too), where
 * another tab's would make the press say it was not sent. */
export const renewalHeldHere = (reader: string) => renewingHere.has(reader)

/** Each reader's last quiet renewal start in this browser, across tabs.
 * With no Web Locks nothing runs: no key can be made there
 * (lib/browser/crossTabLock.ts). */
const START_KEY = 'qt:practice-renewal-start:'
function lastStart(reader: string | null): number | null {
  try {
    const raw = window.localStorage.getItem(START_KEY + (reader ?? ''))
    const at = raw === null ? NaN : Number(raw)
    return Number.isFinite(at) ? at : null
  } catch {
    return null
  }
}
function noteStart(reader: string | null, at: number) {
  try {
    window.localStorage.setItem(START_KEY + (reader ?? ''), String(at))
  } catch {
    // A private window may refuse: this tab's own wait still holds.
  }
}

/** Forget the last quiet renewals (tests). */
export function resetQuietRenewal() {
  renewals.clear()
}
