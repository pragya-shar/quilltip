/**
 * Asks the server to drop the saved first tips this browser signed out of
 * (./savedTipNote), with no sign-in: `savedTips.signedOut`. Loaded only where
 * there is one to ask for. Asked on each page, when the network is back, and
 * every minute while the page stays open, until the server has answered.
 */
import { api } from '@/convex/_generated/api'
import { convexHttp } from '@/components/newcomer/live/passkeyHttp'
import { savedWords } from '../savedTipWords'
import { forgetSavedTip, savedTipsToDrop } from './savedTipNote'

/** `ended`: never sent, for certain. `none`: nothing is known of it, and
 * nothing of it can be sent. */
type Answer = 'ended' | 'sent' | 'none'

const CALL_LIMIT_MS = 15_000
export const ASK_AGAIN_MS = 60_000

/** What the server said to this page, by tip. */
const answers = new Map<string, Answer>()
/** Tips a page tells its reader of: asked for even when another tab had the
 * answer first and removed the note. */
const followed = new Set<string>()
const heard = new Set<() => void>()

async function ask(requestId: string): Promise<Answer | null> {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL
  if (!url) return null
  const answer = await convexHttp(
    url,
    'mutation',
    api.savedTips.signedOut,
    { requestId },
    null,
    fetch,
    { timeoutMs: CALL_LIMIT_MS }
  ).catch(() => null)
  return answer === 'ended' || answer === 'sent' || answer === 'none'
    ? answer
    : null
}

const open = () => [
  ...new Set([
    ...savedTipsToDrop(),
    ...[...followed].filter((id) => !answers.has(id)),
  ]),
]

let asking: Promise<void> | null = null
let again: ReturnType<typeof setTimeout> | undefined
let listening = false

async function round() {
  clearTimeout(again)
  const asked = new Set<string>()
  // One that comes while the others are asked for is asked for too.
  for (;;) {
    const next = open().filter((id) => !asked.has(id))
    if (next.length === 0) break
    await Promise.all(
      next.map(async (id) => {
        asked.add(id)
        const answer = await ask(id)
        // No answer: the note stays, and is asked for again.
        if (!answer) return
        answers.set(id, answer)
        forgetSavedTip(id)
      })
    )
    for (const hear of heard) hear()
  }
  if (open().length > 0)
    again = setTimeout(() => void askForSavedTips(), ASK_AGAIN_MS)
}

/** Asks for every tip this browser signed out of. One round at a time. */
export function askForSavedTips(): Promise<void> {
  if (!listening) {
    listening = true
    window.addEventListener('online', () => void askForSavedTips())
  }
  asking ??= round().finally(() => {
    asking = null
  })
  return asking
}

/**
 * What the page that follows a sign-out says of the tips it was to drop
 * (`tips`), now and once the server has answered for each. Returns how to
 * stop.
 */
export function followSavedTips(
  tips: readonly string[],
  say: (words: string | null) => void
): () => void {
  const tell = () => {
    const said = tips.map((id) => answers.get(id))
    say(
      said.includes(undefined)
        ? savedWords.leftOpen
        : said.includes('ended')
          ? savedWords.leftEnded
          : said.includes('sent')
            ? savedWords.leftSent
            : null
    )
  }
  for (const id of tips) followed.add(id)
  heard.add(tell)
  tell()
  void askForSavedTips()
  return () => {
    heard.delete(tell)
    for (const id of tips) followed.delete(id)
  }
}
