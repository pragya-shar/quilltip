import { useEffect, useState } from 'react'
import { useAccount } from '@/lib/auth/account'
import { usePocketSource } from '@/lib/pocket/source'
import type { ActivityItem, ActivityView } from '@/lib/pocket/types'
import type { PocketProps } from '@/shell/pocket/tipsToYou'
import { useAsked } from './asked'

/** A source that cannot read one tip. */
const noTip = () => Promise.resolve(null)
const noAsk = () => noTip

/**
 * The tip the balance was opened for (`PocketProps.tip`), of those the reader
 * sent: from their list, else read once by its id, since the list loads the
 * newest tips and a writer can thank an older one. No page of the list, and
 * nothing that stays subscribed. Null while it is not known, and for none:
 * nobody asked for one, or the server did not give it.
 */
export function useAskedTip(sent: ActivityView): ActivityItem | null {
  const asked = useAsked()
  const account = useAccount()
  const ask = (usePocketSource().useAskTip ?? noAsk)()
  const [answer, setAnswer] = useState<{
    asked: PocketProps
    account: typeof account
    tip: ActivityItem | null
  } | null>(null)
  const listed = asked?.tip
    ? sent.items.find((item) => item.id === asked.tip)
    : undefined
  const missing = Boolean(asked?.tip) && sent.status === 'ready' && !listed
  useEffect(() => {
    if (!missing || !asked?.tip || !account) return
    let live = true
    const told = (tip: ActivityItem | null) => {
      if (live) setAnswer({ asked, account, tip })
    }
    // Not read (no network, an older server): the balance opens as ever.
    ask(asked.tip).then(told, () => told(null))
    return () => {
      live = false
    }
  }, [missing, asked, account, ask])
  if (!missing) return listed ?? null
  return answer?.asked === asked && answer.account === account
    ? answer.tip
    : null
}
