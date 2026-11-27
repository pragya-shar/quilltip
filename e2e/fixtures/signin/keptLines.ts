import {
  setKeptLinesSource,
  type KeptLine,
} from '../../../lib/auth/afterSignIn'

// `?kept=N`: N lines kept in this browser while signed out, and a merge
// that accepts them all, standing in for the Read surface's browser store
// and the keeps backend. The store's key is the one they will use.
const KEY = 'quilltip:kept-lines:v1'
const count = Number(new URLSearchParams(location.search).get('kept') ?? 0)

if (count > 0 && localStorage.getItem(KEY) === null) {
  const lines: KeptLine[] = Array.from({ length: count }, (_, n) => ({
    articleId: `a${n}`,
    href: `/theo/a${n}`,
    title: 'Leave It Overnight',
    writerName: 'Theo Marsh',
    quote: `Kept line ${n + 1}.`,
    startOffset: 0,
    endOffset: 12,
    contentVersion: 1,
    keptAt: Date.now() - n,
  }))
  localStorage.setItem(KEY, JSON.stringify(lines))
}

setKeptLinesSource({
  read: () => JSON.parse(localStorage.getItem(KEY) ?? '[]') as KeptLine[],
  merge: async (items) => ({ added: items.length, already: 0, skipped: 0 }),
  clear: () => localStorage.removeItem(KEY),
})
