import type { AfterSignInStep } from '@/lib/auth/afterSignIn'
import { FIRST_TIP_SHEET, firstTip, firstTipWriter } from '@/shell/firstTip'
import { sheetStack } from '@/shell/sheetStack'
import { firstTipTitle } from './title'
import { FLOW_LIMIT_MS, PENDING_RETRY_MS, type TipIntent } from './flow'
import { giftMark } from './giftMark'
import type {
  GiftKeyResult,
  GiftRefusal,
  NewcomerServices,
  PracticeKeyServices,
} from './services'
import { words } from './words'
import { MAX_KEY_DAYS } from '@/convex/lib/practiceKeyDays'
import { pressTooOld } from '@/lib/payments/firstTipRequest'
import type { PressFacts } from '@/lib/payments/types'
import { RENEW_AHEAD_MS } from './renewAhead'

/**
 * Practice money on a phone without a live key for it: a reader who signed
 * in on a new phone, or a phone whose key ended. The grantor registers
 * this browser's key for the unspent gift: no sheet, no prompt, no
 * transfer. Then the tip the reader presses sends from practice money. A
 * phone that never had the key is told once; a renewal says nothing.
 */

const DAY_MS = 24 * 60 * 60_000

export { RENEW_AHEAD_MS }

type Clock = {
  now(): number
  /** Between asks while the answer is pending. */
  wait(ms: number): Promise<void>
  /** The bound on one ask. */
  after(ms: number): Promise<void>
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))
const realClock: Clock = { now: () => Date.now(), wait: sleep, after: sleep }

/** The ask under way, shared: a press during a quiet renewal (or a
 * sign-in step) waits for the same answer instead of asking for a second
 * key. Each ask is a new device key on the server, so two would be two
 * keys. */
let asking: {
  account: string | null
  renewOnly: boolean
  answer: Promise<GiftKeyResult>
} | null = null

/** A reader's key request that outlived its wait: the bound ends the wait,
 * not a request already sent. The next ask for that reader waits for it
 * first, so two of the reader's requests never run at once; if it
 * registered the key, its answer is that ask's. Given up on after
 * LATE_CAP_MS, so one that never settles blocks no ask for longer. */
const late = new Map<
  string | null,
  { answer: Promise<GiftKeyResult | null>; since: number }
>()

/** How long a late request is waited on by the reader's later asks. */
export const LATE_CAP_MS = 2 * FLOW_LIMIT_MS

/** Forget the asks under way and the late requests (tests). */
export function resetKeyAsks() {
  asking = null
  late.clear()
}

function registerKey(
  services: Pick<PracticeKeyServices, 'registerGiftKey' | 'account'>,
  /** The time this ask may take, read when it starts asking (after any
   * wait for the reader's earlier request). */
  limitMs: () => number,
  clock: Clock,
  renewOnly = false,
  /** The reader the ask is for, as the caller knew them (a press's own
   * reader); else the session's now. */
  reader?: string | null
): Promise<GiftKeyResult> {
  // Shared only by the same account: another reader on this page asks for
  // their own key.
  const account = reader === undefined ? services.account() : reader
  const under = asking?.account === account ? asking : null
  if (under && (under.renewOnly === renewOnly || renewOnly)) return under.answer
  // A press during a quiet renewal: it waits for that renewal (never two
  // asks at once); a key it registered answers the press too, else the
  // press asks for its own.
  const before = under?.answer.catch(() => null) ?? Promise.resolve(null)
  const mine = {
    account,
    renewOnly,
    answer: before
      .then((renewed) =>
        renewed?.ok === true
          ? renewed
          : askForKey(services, limitMs, clock, renewOnly, account)
      )
      .finally(() => {
        if (asking === mine) asking = null
      }),
  }
  asking = mine
  return mine.answer
}

/** The key, asked again while the answer is pending, within the limit. */
async function askForKey(
  services: Pick<PracticeKeyServices, 'registerGiftKey' | 'account'>,
  limitMs: () => number,
  clock: Clock,
  renewOnly: boolean,
  reader: string | null
): Promise<GiftKeyResult> {
  // The reader's earlier request still under way: this ask waits for it,
  // within the same bound, and the time left is read after the wait. One
  // out for longer than LATE_CAP_MS is given up on.
  const earlier = late.get(reader)
  if (earlier && clock.now() - earlier.since > LATE_CAP_MS) late.delete(reader)
  else if (earlier) {
    const settled = await Promise.race([
      earlier.answer.then((answer) => ({ answer })),
      clock.after(Math.max(0, limitMs())).then(() => null),
    ])
    if (!settled) return { ok: false, reason: 'network' }
    // It registered the key, and its reader is still the one signed in:
    // that is this ask's answer, with no request.
    if (settled.answer?.ok === true && services.account() === reader) {
      if (late.get(reader) === earlier) late.delete(reader)
      giftMark.set(reader)
      return settled.answer
    }
  }
  const limit = limitMs()
  if (limit <= 0) return { ok: false, reason: 'network' }
  const end = clock.now() + limit
  // Ended with this wait, whichever way: an ask still under way then
  // registers, writes and sends nothing afterwards.
  const ended = new AbortController()
  try {
    for (;;) {
      const call = services.registerGiftKey({
        signal: ended.signal,
        reader,
        renewOnly,
      })
      const answer = await Promise.race([
        call,
        clock.after(Math.max(0, end - clock.now())).then(() => 'late' as const),
      ])
      if (answer === 'late') {
        // Past the bound, the request may still reach the server: kept
        // until it settles, for the reader's next ask to wait on.
        // A late answer that registered the key stays, for the next ask
        // (and sets the mark); any other goes when it settles.
        const kept = {
          answer: call.catch(() => null),
          since: clock.now(),
        }
        // Only while its reader is the one signed in: the mark has one
        // slot, and is never set for a reader who has gone.
        void kept.answer.then((settled) => {
          if (settled?.ok === true && services.account() === reader)
            giftMark.set(reader)
          else if (late.get(reader) === kept) late.delete(reader)
        })
        late.set(reader, kept)
        return { ok: false, reason: 'network' }
      }
      // The mark is the reader's this wait was for, while they are the one
      // signed in (it has one slot).
      if (answer.ok === true && services.account() === reader)
        giftMark.set(reader)
      if (answer.ok !== 'pending') return answer
      if (clock.now() + PENDING_RETRY_MS > end)
        return { ok: false, reason: 'network' }
      await clock.wait(PENDING_RETRY_MS)
    }
  } finally {
    ended.abort()
  }
}

/**
 * The step after a passkey sign-in from the first-tip sheet ("I have an
 * account"): this phone gets the gift's key, and the reader is told once,
 * above the dock. The intent waits for its own press.
 */
export function practiceHereAfterSignIn(
  services: Pick<PracticeKeyServices, 'registerGiftKey' | 'account'>,
  clock: Clock = realClock
): AfterSignInStep {
  return {
    name: 'first-tip-practice-here',
    run: async (signedIn) => {
      // For the user this sign-in signed in, never one another tab signed
      // in since: with another session here now, nothing is asked.
      // With the sign-in's own user unknown (unread when it finished),
      // nothing: the next press asks for its own reader.
      const reader = signedIn ? signedIn.user : services.account()
      if (!reader || services.account() !== reader) return null
      const first = !giftMark.had(reader)
      const start = clock.now()
      try {
        // Its time is counted from its start, a wait for a late request
        // included, as the press's is.
        const answer = await registerKey(
          services,
          () => FLOW_LIMIT_MS - (clock.now() - start),
          clock,
          false,
          reader
        )
        return answer.ok === true && first ? words.practiceHere : null
      } catch {
        // The press asks again (tipFromPracticeHere).
        return null
      }
    },
  }
}

/**
 * A signed-in reader's press on a phone without the gift's key, while
 * practice money covers the tip (`tipFromPracticeHere` in shell/firstTip,
 * which has already shown "Sending $1" as `opening` with this `id`): the
 * key is registered, then the bar sends exactly this tip (`ready`).
 * Anything else ends in `refused`: the bar says the tip was not sent.
 */
export async function tipFromPracticeHere(
  intent: TipIntent,
  services: Pick<PracticeKeyServices, 'registerGiftKey' | 'account'> &
    Partial<Pick<NewcomerServices, 'notePress'>>,
  options: {
    id: string
    /** The signed-in reader who pressed: the bar sends only from them. */
    user?: string | null
    /** What the press was when it began; else one of now, with no number. */
    press?: PressFacts
    clock?: Clock
  }
): Promise<void> {
  const { id } = options
  const clock = options.clock ?? realClock
  const first = !giftMark.had(
    options.user === undefined ? services.account() : options.user
  )
  const start = clock.now()
  const pressedAt = options.press?.at ?? start
  // A phone that slept in one of the waits hears its answer as it wakes, and
  // the reader has moved on: an old press sends nothing.
  const old = () => pressTooOld(pressedAt, clock.now())
  if (old()) return firstTip.endedOff(id)
  // XLM's price at the press, read before the key is asked for: the bar
  // hands this tip only at it, and with none known it is not sent.
  const pressPrice = (services.notePress?.() ?? Promise.resolve(null)).catch(
    () => null
  )
  const ask = async (): Promise<GiftKeyResult> => {
    try {
      // For the reader who pressed, never whoever is signed in once the
      // press's code has loaded.
      return await registerKey(
        services,
        () => FLOW_LIMIT_MS - (clock.now() - start),
        clock,
        false,
        options.user === undefined ? undefined : options.user
      )
    } catch {
      return { ok: false, reason: 'network' }
    }
  }
  // A quiet renewal under way answers this press too; if it fails, the
  // press asks for its own key (registerKey).
  const answer = await ask()
  const priceUsd = answer.ok === true ? await pressPrice : null
  // Only the press that is still showing.
  const now = firstTip.get()
  if (now.phase !== 'opening' || now.id !== id) return
  if (answer.ok === true) {
    // The key is here for the next press all the same.
    if (old()) return firstTip.endedOff(id)
    firstTipWriter.set({
      phase: 'ready',
      id,
      articleId: intent.articleId,
      passage: intent.passage,
      amount: intent.amount,
      account: options.user ?? null,
      ...(priceUsd ? { priceUsd } : {}),
      pressedAt,
      ...(options.press
        ? {
            steady: options.press.steady,
            seenRevision: options.press.seenRevision,
          }
        : {}),
      // This phone's first key came with this press: said once, with Sent.
      ...(first ? { note: words.practiceReady } : {}),
    })
    return
  }
  // The practice money is spent, or today's is out: the first tip's
  // refusal, with its way on (Add money, or later). No answer: the bar
  // says nothing was sent (`notSent`, at the key step), and the next press
  // asks again.
  const reason: GiftRefusal =
    answer.ok === 'none'
      ? 'run-out'
      : answer.ok === false
        ? answer.reason
        : 'network'
  firstTipWriter.set({
    phase: 'refused',
    id,
    articleId: intent.articleId,
    ...(reason === 'network' ? { notSent: true, atKey: true } : {}),
  })
  // 'sign-in-again' (a key past its renewal window, or a new phone on an
  // older session): the sheet asks for the account's own passkey once,
  // then this phone's key (flow.refusedHere).
  if (reason !== 'network')
    sheetStack.open(FIRST_TIP_SHEET, {
      intent,
      title: firstTipTitle(intent),
      refused: reason,
      // The reader who pressed: a renewal confirms only theirs.
      ...(options.user !== undefined ? { user: options.user } : {}),
    })
}

/**
 * Out of sight: this browser had the key, and it has ended or ends within
 * RENEW_AHEAD_MS. A new key with no prompt and no words; a refusal changes
 * nothing now (the next press finds it). A phone that never had the key
 * is not this case.
 */
export async function renewQuietly(
  services: PracticeKeyServices,
  clock: Clock = realClock,
  /** The reader the caller read (its throttle is theirs); else the
   * session's now. Read once: every step is for this reader. */
  forReader?: string | null
): Promise<
  | 'fresh'
  | 'renewed'
  | 'not-renewed'
  | 'never-had'
  | 'not-held'
  | 'ended-long-ago'
  | 'reader-changed'
> {
  const reader = forReader === undefined ? services.account() : forReader
  // Only for the signed-in account whose key this browser held, and only
  // while this browser still holds that key (the renewal proves it). A
  // new phone is a visible step: the sign-in or the press.
  if (reader === null || !giftMark.had(reader)) return 'never-had'
  const start = clock.now()
  // Bounded: a read that never answers ends this renewal, not every
  // renewal of the reader (the tab's lock is let go).
  const key = await Promise.race([
    services.giftKey(),
    clock.after(FLOW_LIMIT_MS).then(() => null),
  ])
  if (!key) return 'not-renewed'
  // The key read is the session's: it says nothing of this reader if
  // another signed in meanwhile.
  if (services.account() !== reader) return 'reader-changed'
  if (!key.held) return 'not-held'
  // Left by the server's ledgers when known, never this device's clock.
  const left = key.leftMs ?? key.endsAt - clock.now()
  if (left > RENEW_AHEAD_MS) return 'fresh'
  // Ended longer ago than a key lives: the server renews it no more, and
  // would take the request as a new phone's. That is a visible step (the
  // sign-in or the press), never a quiet one.
  if (-left > MAX_KEY_DAYS * DAY_MS) return 'ended-long-ago'
  try {
    // A renewal only: proven by the key held here, or nothing is sent.
    const answer = await registerKey(
      services,
      () => FLOW_LIMIT_MS - (clock.now() - start),
      clock,
      true,
      reader
    )
    return answer.ok === true ? 'renewed' : 'not-renewed'
  } catch {
    return 'not-renewed'
  }
}
