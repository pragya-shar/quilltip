import type {
  KeptLine,
  KeptView,
  ShelfTip,
  ShelfTipsView,
} from '../../../components/shelf/types'

/**
 * One fixture page, from its query string:
 * - `auth`: signed-out (default), signed-in, loading (never answers);
 * - `tips`: ready (default), empty, not-connected, unavailable;
 * - `kept`: ready (default), more (a second page after "Show more"),
 *   empty, unavailable, throw (the account's query throws while rendering,
 *   until the page sets `window.__shelfKeptFails = false`);
 * - `long`: worst-case text in every row;
 * - `delay`: ms before the account answers (300).
 */
export type ShelfState = {
  auth: 'signed-out' | 'signed-in' | 'loading'
  tips: 'ready' | 'empty' | 'not-connected' | 'unavailable'
  kept: 'ready' | 'more' | 'empty' | 'unavailable' | 'throw'
  long: boolean
  delay: number
}

export function shelfState(search: string): ShelfState {
  const q = new URLSearchParams(search)
  const pick = <T extends string>(name: string, values: T[], fallback: T) =>
    (values as string[]).includes(q.get(name) ?? '')
      ? (q.get(name) as T)
      : fallback
  return {
    auth: pick('auth', ['signed-in', 'loading'], 'signed-out'),
    tips: pick('tips', ['empty', 'not-connected', 'unavailable'], 'ready'),
    kept: pick('kept', ['more', 'empty', 'unavailable', 'throw'], 'ready'),
    long: q.get('long') === '1',
    delay: Number(q.get('delay') ?? 300) || 0,
  }
}

export const NOW = Date.UTC(2026, 10, 28, 12)
const LONG = 'Unbreakablewordwithoutanyspacesthatkeepsgoingandgoingandgoing'

export function fixtureTips(state: ShelfState): ShelfTip[] {
  const extra = state.long ? ` ${LONG}` : ''
  return [
    {
      id: 'tipfixture0001',
      counterparty: { name: `Tomás Reyes${extra}`, username: 'tomas' },
      article: {
        title: 'What my grandmother’s ledger taught me about money',
        href: '/tomas/ledger',
      },
      passage: `She wrote down every coin she ever gave away.${extra}`,
      amount: { cents: 300, display: '$3.00' },
      status: 'sent',
      at: NOW - 60 * 60 * 1000,
    },
    {
      id: 'tipfixture0002',
      counterparty: { name: 'Jun Park', username: 'jun' },
      article: { title: `Against the infinite scroll${extra}`, href: null },
      passage: null,
      amount: { cents: 100, display: '$1.00' },
      status: 'not-paid',
      at: NOW - 3 * 24 * 60 * 60 * 1000,
    },
  ]
}

export function tipsView(state: ShelfState): ShelfTipsView {
  if (state.tips === 'not-connected') return { status: 'not-connected' }
  if (state.tips === 'unavailable') return { status: 'unavailable' }
  const items = state.tips === 'empty' ? [] : fixtureTips(state)
  return {
    status: 'ready',
    items,
    receiptProps: (id) => ({ item: items.find((tip) => tip.id === id) }),
  }
}

export function fixtureKept(state: ShelfState): KeptLine[] {
  const extra = state.long ? ` ${LONG}` : ''
  return [
    {
      id: 'keptfixture0001',
      text: `He kept it so the dark would know someone was awake.${extra}`,
      href: '/noor/ras-al-hadd?highlight=keptfixture0001',
      articleTitle: 'The last keeper of the Ras al-Hadd light',
      writer: `noor${extra}`,
      at: NOW - 2 * 24 * 60 * 60 * 1000,
    },
    {
      id: 'keptfixture0002',
      text: 'A feed never ends, which is exactly why nothing in it is ever finished.',
      href: '/jun/against-the-infinite-scroll?highlight=keptfixture0002',
      articleTitle: 'Against the infinite scroll',
      writer: 'Jun Park',
      at: NOW - 9 * 24 * 60 * 60 * 1000,
    },
  ]
}

/** The second page for `kept=more`. */
export const KEPT_SECOND_PAGE = {
  id: 'keptfixture0003',
  text: 'An older line, on the second page.',
  href: '/ama/noon?highlight=keptfixture0003',
  articleTitle: 'A city that sleeps at noon',
  writer: 'Ama Mensah',
  at: NOW - 20 * 24 * 60 * 60 * 1000,
}

export function keptStatus(state: ShelfState): KeptView['status'] {
  // Ready for every case but unavailable; `more` pages through two.
  return state.kept === 'unavailable' ? 'unavailable' : 'ready'
}
