import type { FunctionReturnType } from 'convex/server'
import type { FirstTipAbout, FirstTipState } from './firstTipState'
import { IDLE, firstTipState, firstTipUnderWay } from './firstTipState'
import { firstTipWriter } from './firstTip'
import { savedWords } from './savedTipWords'
import { noteResult } from '@/lib/payments/pressAfterResult'
import { paymentsStore } from '@/lib/payments/store'
import { showToast } from '@/system/toast'
import { giftMark } from '@/components/newcomer/giftMark'
import { sheetStack } from './sheetStack'
import { forgetSavedTip, onlySavedTip } from './signOut/savedTipNote'
import { api } from '@/convex/_generated/api'
import { convexHttp } from '@/components/newcomer/live/passkeyHttp'
import { sessionToken } from '@/components/newcomer/live/storedToken'

/**
 * A first tip saved while the network costs too much for a first gift
 * (convex `savedTips`), on the reader's pages. The press that saves it
 * writes the first tip's store itself (components/newcomer/flow.ts); from
 * then on, on every page and on every later visit, the server's own word of
 * it comes here (`hearSavedTip`, from shell/QuietRenewal.tsx, late on every
 * signed-in page) and becomes the store's:
 * - `saved`: the bar, Balance and the Pocket say "Saved, not sent";
 * - `sent`: said once, and only on the server's word; its practice money
 *   came to the key of the browser that saved it;
 * - `ended`: said once, with why.
 * Then the server is told it was said (`savedTips.seen`), so no later page
 * says it again. From then on, while the reader may still start a first tip,
 * the server says `again`: the article bar offers it, signed in.
 */

/** A saved first tip, as `savedTips.mine` tells its reader. */
type Tip = {
  requestId: string
  state: 'saved' | 'sent' | 'ended'
  articleId: string
  /** Null when the article is not there to open. */
  path: string | null
  title: string | null
  writer: string
  highlight?: { text: string; startOffset: number; endOffset: number } | null
  amountCents: number
  endsAt: number
  sentAt?: number | null
  reason?: string | null
  /** The reader it belongs to. */
  reader: string
  /** This browser's session saved it: signing out here drops it. */
  here?: boolean
}

/** What `savedTips.mine` answers for the signed-in reader. */
export type SavedTipAnswer =
  | Tip
  /** Their saved tip ended unsent, was told, and they may start again: with
   * their account's own passkey. */
  | { state: 'again'; reader: string; credentialId: string }
  | null

/** How long a call about a saved tip gets. */
const CALL_LIMIT_MS = 15_000

/** The tip the server has spoken of to this page, or this browser's record
 * of an earlier one: "none" from the server ends only that one, never a tip
 * this page has just saved and the server's word is still to come for. */
let known: string | null = null
/** Tips whose end this page has said: an older word of one ("saved") does
 * not bring it back, and nothing is said of it again. */
const said = new Set<string>()
/** The server's last word. */
let latest: Tip | null = null

const restored = firstTipState.get()
if (restored.phase === 'saved') known = restored.id

const amountOf = (cents: number) => {
  const display = `$${(cents / 100).toFixed(2)}`
  return { cents, display, short: display.replace(/\.00$/, '') }
}

const aboutOf = (tip: Tip): FirstTipAbout => ({
  amount: amountOf(tip.amountCents).short,
  writer: tip.writer,
  title: tip.title,
})

/** The reader this page's session is signed in as now, or null. */
const reader = () => {
  paymentsStore.readSession()
  return paymentsStore.get().session?.split('|')[0] ?? null
}

/** A call about the saved tip as the signed-in reader; undefined with no
 * answer. */
async function ask(fn: unknown, requestId: string): Promise<unknown> {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  const token = sessionToken()
  if (!url || !token) return undefined
  return convexHttp(url, 'mutation', fn, { requestId }, token, fetch, {
    timeoutMs: CALL_LIMIT_MS,
  }).catch(() => undefined)
}

/** The page is in sight: what is said now can be read. */
const inSight = () =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden'

/** The store shows this very tip already. */
const shows = (tip: Tip, now: FirstTipState) =>
  now.phase === 'saved' &&
  now.id === tip.requestId &&
  now.endsAt === tip.endsAt &&
  !now.elsewhere === (tip.here !== false)

const letGo = () => {
  if (firstTipState.get().phase === 'saved') firstTipWriter.set(IDLE)
}

/** Its end is said here: the server is told, so no later page says it. First,
 * no press that began before this is a tip any more. */
function over(tip: Tip) {
  noteResult(tip.reader, [tip.requestId])
  said.add(tip.requestId)
  known = null
  void ask(api.savedTips.seen, tip.requestId)
}

/** The server's word of it. Sent: its practice money came to the key of the
 * browser that saved it. */
function take(tip: Tip) {
  latest = tip
  if (tip.state === 'sent' && tip.here !== false) giftMark.set(tip.reader)
}

/** The store follows the server's last word, once no press is under way. */
function settle() {
  const tip = latest
  // Another reader is here now: the last one's tip is not theirs to see.
  if (tip && tip.reader !== reader()) latest = null
  if (!tip || !latest || firstTipUnderWay() || said.has(tip.requestId)) return
  if (tip.state === 'saved') {
    known = tip.requestId
    if (shows(tip, firstTipState.get())) return
    const { highlight } = tip
    firstTipWriter.set({
      phase: 'saved',
      id: tip.requestId,
      reader: tip.reader,
      articleId: tip.articleId,
      path: tip.path,
      passage: highlight
        ? {
            text: highlight.text,
            startOffset: highlight.startOffset,
            endOffset: highlight.endOffset,
          }
        : null,
      amount: amountOf(tip.amountCents),
      about: aboutOf(tip),
      endsAt: tip.endsAt,
      ...(tip.here === false ? { elsewhere: true } : {}),
    })
    return
  }
  // The reader's own drop answers their press: it waits for nothing.
  const dropped = tip.state === 'ended' && tip.reason === 'dropped'
  if (!inSight() && !dropped) return
  over(tip)
  const about = aboutOf(tip)
  if (tip.state === 'ended' && !dropped)
    return firstTipWriter.savedEnded({
      id: tip.requestId,
      reader: tip.reader,
      articleId: tip.articleId,
      about,
      why: savedWords.why(tip.reason ?? undefined),
    })
  letGo()
  showToast(
    dropped
      ? {
          title: savedWords.dropped,
          description: savedWords.droppedDetail,
          tone: 'info',
        }
      : {
          title: savedWords.sent(about, tip.sentAt ?? null, Date.now()),
          tone: 'done',
        }
  )
}

let following = false

/** The server's word of this reader's saved tip, each time it changes. */
export function hearSavedTip(answer: SavedTipAnswer) {
  // Never another reader's tip (a sign-in in another tab).
  if (answer && answer.reader !== reader()) {
    latest = null
    return
  }
  const again = answer?.state === 'again' ? answer : null
  const tip = answer?.state === 'again' ? null : answer
  latest = null
  if (tip) take(tip)
  const user = reader()
  if (tip && user) firstTipWriter.savedWord(user)
  // The browser's note for a sign-out goes with its tip. None at all is also
  // what the server says of nobody: then the notes stay for the sign-out.
  if (tip && tip.state !== 'saved') forgetSavedTip(tip.requestId)
  if (reader()) onlySavedTip(tip?.state === 'saved' ? tip.requestId : null)
  if (!following) {
    following = true
    // A press that ends, and a page that comes back into sight. No other
    // change of the store (a sign-out's) brings a saved tip back.
    let busy = firstTipUnderWay()
    firstTipState.subscribe(() => {
      const was = busy
      busy = firstTipUnderWay()
      if (was && !busy) settle()
    })
    // Its reader leaves: a word from before that is not used again.
    paymentsStore.subscribe(() => {
      const now = paymentsStore.get().session?.split('|')[0]
      if (latest && latest.reader !== now) latest = null
    })
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', settle)
  }
  if (!tip) {
    // None any more: said on another page or phone. Or dropped here, and the
    // answer to that never came: how it ended is asked once more.
    const now = firstTipState.get()
    if (now.phase === 'saved' && now.id === known) {
      // It may have been sent: a press from before this is no tip. Noted
      // before the bar has its button back. With no saved tip shown there is
      // nothing to note: "none" is also what every other reader hears.
      noteResult(now.reader, [now.id])
      letGo()
      if (unanswered?.id === now.id) void dropSavedTip(unanswered)
    }
  }
  firstTipWriter.startAgain(
    again && { user: again.reader, credentialId: again.credentialId }
  )
  if (tip) settle()
}

/** Opens the saved tip: from the tip bar with the article it is on, from
 * the balance with none. */
export const openSavedTip = (articleId: string | null) =>
  sheetStack.open('saved-tip', { on: articleId })

type Saved = Extract<FirstTipState, { phase: 'saved' }>

/** The tip whose drop had no answer: it may have reached the server. */
let unanswered: Saved | null = null

/**
 * The reader drops the saved tip. How it ended is the server's answer, said
 * as its own word of it is: dropped, or sent or ended before the press.
 * `no-answer`: whether it is still saved is not known.
 */
export async function dropSavedTip(tip: Saved): Promise<'over' | 'no-answer'> {
  const answer = (await ask(api.savedTips.drop, tip.id)) as
    | FunctionReturnType<typeof api.savedTips.drop>
    | null
    | undefined
  // Another reader is here by now: it is not theirs to hear.
  if (tip.reader !== reader()) return 'over'
  if (answer?.state !== 'sent' && answer?.state !== 'ended') {
    const now = firstTipState.get()
    const shown = now.phase === 'saved' && now.id === tip.id
    const asked = unanswered === tip
    unanswered = tip
    // The server has it no more, and nothing was said: asked once more.
    if (!shown && !asked && !said.has(tip.id)) return dropSavedTip(tip)
    return 'no-answer'
  }
  unanswered = null
  forgetSavedTip(tip.id)
  take({
    ...answer,
    requestId: tip.id,
    articleId: tip.articleId,
    path: tip.path,
    title: tip.about.title,
    writer: tip.about.writer,
    amountCents: tip.amount.cents,
    endsAt: tip.endsAt,
    reader: tip.reader,
    here: !tip.elsewhere,
  })
  settle()
  return 'over'
}

/** Before a sign-out: what it drops, in the browser that saved it. */
export function savedTipSignOut(userId: string | null): string | null {
  const now = firstTipState.get()
  return userId &&
    userId === reader() &&
    now.phase === 'saved' &&
    !now.elsewhere
    ? navigator.onLine === false
      ? savedWords.signOutOffline(now.about)
      : savedWords.signOut(now.about)
    : null
}
