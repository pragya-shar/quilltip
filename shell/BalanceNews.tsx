'use client'

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { onRowsMemory, readRowsMemory } from '@/components/today/rowsMemory'
import { useAccount } from '@/lib/auth/account'
import { TIPS_TO_YOU, YOUR_TIPS } from './pocket/tipsToYou'

/** What waits in the balance: its words for a screen reader, the heading a
 * press opens at, and the tip a thanks was said for, where it is known. */
export type News = { words: string; at: string; tip?: string }

const TIPS: News = { words: 'New tips to you', at: TIPS_TO_YOU }
const THANKS: News = { words: 'A writer thanked you', at: YOUR_TIPS }

/** What waits, as one word: `tips`, or `thanks:` and the tip's id. Tips to a
 * writer come first, as on Today (components/today/ownRows.ts). */
function waitingFor(account: string | null | undefined): string | null {
  if (!account) return null
  try {
    const { account: owner, tips, thanks } = readRowsMemory(localStorage)
    if (owner !== account) return null
    return tips ? 'tips' : thanks ? `thanks:${thanks.tip ?? ''}` : null
  } catch {
    return null
  }
}

function newsOf(waiting: string | null): News | null {
  if (!waiting) return null
  if (waiting === 'tips') return TIPS
  const tip = waiting.slice('thanks:'.length)
  return tip ? { ...THANKS, tip } : THANKS
}

/**
 * The dot on the balance item: tips to this writer, or a writer's thanks,
 * that this browser has not shown yet. Today shows them only from the next
 * visit on, so its content never moves; the dot says it in the same visit,
 * and on every page until Balance or Today has shown them. It asks the
 * server for nothing: it reads what Today's own answers left
 * (components/today/rowsMemory.ts), for the account signed in now.
 */
export function BalanceNews({
  onChange,
}: {
  onChange: (news: News | null) => void
}) {
  const account = useAccount()
  const waiting = useSyncExternalStore(
    onRowsMemory,
    () => waitingFor(account),
    () => null
  )
  const news = useMemo(() => newsOf(waiting), [waiting])
  useEffect(() => {
    onChange(news)
    return () => onChange(null)
  }, [news, onChange])
  return news ? <span className="qt-balance-news" aria-hidden="true" /> : null
}
