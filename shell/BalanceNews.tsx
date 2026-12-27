'use client'

import { useEffect, useSyncExternalStore } from 'react'
import { onRowsMemory, readRowsMemory } from '@/components/today/rowsMemory'
import { useAccount } from '@/lib/auth/account'
import { TIPS_TO_YOU, YOUR_TIPS } from './pocket/tipsToYou'

/** What waits in the balance: its words for a screen reader, and the
 * heading a press opens at. */
export type News = { words: string; at: string }

const TIPS: News = { words: 'New tips to you', at: TIPS_TO_YOU }
const THANKS: News = { words: 'A writer thanked you', at: YOUR_TIPS }

/** Tips to a writer come first, as on Today (components/today/ownRows.ts). */
function newsFor(account: string | null | undefined): News | null {
  if (!account) return null
  try {
    const memory = readRowsMemory(localStorage)
    if (memory.account !== account) return null
    return memory.tips ? TIPS : memory.thanks ? THANKS : null
  } catch {
    return null
  }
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
  const news = useSyncExternalStore(
    onRowsMemory,
    () => newsFor(account),
    () => null
  )
  useEffect(() => {
    onChange(news)
    return () => onChange(null)
  }, [news, onChange])
  return news ? <span className="qt-balance-news" aria-hidden="true" /> : null
}
