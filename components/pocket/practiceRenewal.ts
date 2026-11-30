import { useEffect } from 'react'
import type { BalanceView } from '@/lib/pocket/types'

/**
 * Keeps practice money's key on this phone live while Balance is read
 * (`renewPracticeKeyQuietly`, shell/firstTipBar.ts), as the app does when
 * it opens signed in (shell/QuietRenewal.tsx): once per visit and reader,
 * for a reader whose practice money started while grants are on.
 * It never prompts, shows nothing and never throws, so Balance says nothing
 * about it: an ask for the key lives in the first-tip sheet, on a press.
 * Its own checks (a key this browser held, and at most once every 10
 * minutes for each reader) are inside it. In a build without the first tip
 * the call and its code are left out; Balance reads the same either way.
 */
export function usePracticeKeyRenewal(
  balance: BalanceView,
  /** Whose figures these are (`<userId>|<sessionId>`), or null. */
  owner: string | null
): void {
  const due =
    balance.status === 'ready' &&
    balance.practice?.started === true &&
    balance.practice.grantsOn
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_FIRST_TIP !== 'passkey') return
    if (!due || !owner) return
    void import('@/shell/firstTipBar')
      .then((m) => m.renewPracticeKeyQuietly())
      .catch(() => {
        // Nothing to say: the next press is the fallback.
      })
  }, [due, owner])
}
