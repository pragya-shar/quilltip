import { useEffect, type RefObject } from 'react'
import { useAccount } from '@/lib/auth/account'

/** This much of a line in view is the line seen. */
const SEEN = 0.99

/**
 * What this browser has not shown is over once it is in view here, not when
 * it only loaded: the writer's new tips with the newest one (the list's
 * first), a writer's thanks with the tip that has the newest, or with its
 * receipt. In view is at least 99% of one line (`line`, inside `box`): a row
 * can be taller than the screen.
 */
export function useSeen(
  box: RefObject<HTMLElement | null>,
  what: { id: string; at: number } | undefined,
  line: string,
  note: (account: string, at: number) => void
) {
  const account = useAccount()
  // By its id too: another one can come first at the same time, in a new row.
  const { id, at } = what ?? {}
  useEffect(() => {
    const shown = box.current?.querySelector(line)
    if (!account || at === undefined || !shown) return
    const observer = new IntersectionObserver(
      (entries) => {
        // The first entry comes at once, whatever is in view.
        if (!entries.some((entry) => entry.intersectionRatio >= SEEN)) return
        observer.disconnect()
        note(account, at)
      },
      { threshold: SEEN }
    )
    observer.observe(shown)
    return () => observer.disconnect()
  }, [account, id, at, box, line, note])
}
