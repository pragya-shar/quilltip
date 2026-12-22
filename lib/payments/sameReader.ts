/**
 * One reader's figures through a new session of their own. A passkey
 * sign-in on a signed-in page gives it a new session of the same account
 * (lib/auth/accountMove.ts `enter`). The store then clears every figure
 * until the server has answered that session, which takes about a second,
 * and the page would draw its loading state in the middle of a press.
 * `holdFigures` keeps what that reader last saw in place meanwhile.
 *
 * Only what is drawn is kept. The store's own figures always come first,
 * and nothing is sent by a kept one: every send reads the store's binding
 * (`paymentsActions.bound`), which holds for no earlier session. Another
 * reader never sees a kept figure: it stands only while this browser's
 * session token names the reader it was held for, and the page is signed in.
 */
import { figuresShown, paymentsStore, type PaymentsState } from './store'

type Views = Pick<
  PaymentsState,
  'balance' | 'readerActivity' | 'writerActivity' | 'earnings'
>
type Figures = Views & Pick<PaymentsState, 'tips'>

const VIEWS = [
  'balance',
  'readerActivity',
  'writerActivity',
  'earnings',
] as const satisfies readonly (keyof Views)[]

/** How long after the press the new session's figures may take, ms. */
export const HOLD_LIMIT_MS = 10_000

const NONE: Figures = {
  balance: null,
  readerActivity: null,
  writerActivity: null,
  earnings: null,
  tips: {},
}

const readerOf = (pair: string | null) => pair?.split('|')[0] ?? null

let held: { reader: string; seen: Figures } | null = null

const heldIn = (s: PaymentsState) =>
  held && s.auth === 'signed-in' && readerOf(s.session) === held.reader
    ? held
    : null

/** The figures to draw: the store's, while they are this session's
 * (`figuresShown`), else the ones held for its reader, else none. */
export function figuresOf(s: PaymentsState): Figures {
  const own = figuresShown(s) ? s : NONE
  const kept = heldIn(s)?.seen
  if (!kept) return own
  return {
    balance: own.balance ?? kept.balance,
    readerActivity: own.readerActivity ?? kept.readerActivity,
    writerActivity: own.writerActivity ?? kept.writerActivity,
    earnings: own.earnings ?? kept.earnings,
    tips: { ...kept.tips, ...own.tips },
  }
}

/** The reader the store holds figures for, also between two sessions of
 * theirs while they are held. */
export const readerIn = (s: PaymentsState): string | null =>
  readerOf(s.owner) ?? heldIn(s)?.reader ?? null

const figuresFor = (reader: string): Figures | null => {
  const s = paymentsStore.get()
  if (readerOf(s.owner) !== reader || !figuresShown(s) || !s.balance)
    return null
  const { balance, readerActivity, writerActivity, earnings, tips } = s
  return { balance, readerActivity, writerActivity, earnings, tips }
}

/**
 * Holds `reader`'s figures from now on. The function returned ends it: once
 * the store has every figure of theirs that was held (at once, when no new
 * session came), and after `HOLD_LIMIT_MS` in any case. Nothing is held
 * when the store has no figures of theirs to begin with.
 */
export function holdFigures(reader: string): () => void {
  const first = figuresFor(reader)
  if (!first) return () => {}
  const mine = { reader, seen: first }
  held = mine
  let late: ReturnType<typeof setTimeout> | undefined
  const end = () => {
    stop()
    clearTimeout(late)
    if (held !== mine) return
    held = null
    // What is drawn may change now, with nothing changed in the store.
    paymentsStore.set({})
  }
  const look = () => {
    const now = figuresFor(reader)
    if (!now || VIEWS.some((view) => !now[view] && mine.seen[view])) return
    mine.seen = now
    if (late !== undefined) end()
  }
  const stop = paymentsStore.subscribe(look)
  return () => {
    if (late !== undefined) return
    late = setTimeout(end, HOLD_LIMIT_MS)
    look()
  }
}
