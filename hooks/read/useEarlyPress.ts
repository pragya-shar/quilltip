'use client'

import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { TAP_WAIT_MS } from '@/lib/payments/store'
import { EARLY_TIP_STORE, FIRST_TIP_RECORD } from '@/shell/earlyTipShared'
import { sheetStack } from '@/shell/sheetStack'

/**
 * How long a tip pressed before the money layer's controller is ready may
 * wait for it: the money layer's own limit for a queued tap. Past this the
 * press is dropped and the bar says so: a tip is never sent seconds after
 * the reader has moved on.
 */
export const EARLY_PRESS_LIMIT_MS = TAP_WAIT_MS

/** A tip press made before the controller was ready, as it was then: when,
 * for which line, the amount the button stated (cents), the user and
 * session it was made in (the money layer's pair, or null), and the tips
 * that had no answer yet (`tipsStood`) at its two ends: as the finger or
 * the key went down (`down`), and at its click (`stood`). `was` is the pair
 * as it went down, where that is known to differ from the click's. */
export type EarlyPress<Line> = {
  at: number
  line: Line
  cents: number
  pair: string | null
  stood: string | null
  down: string | null
  was?: string | null
}

/** The text of this browser's tips with no answer yet, for a press made now:
 * read by the payments code once it is here (`mayBecomeTip`). '' for none,
 * null when the browser refuses the read. After a line break, the browser's
 * record of a first tip: a saved one is a tip with no answer too, and its
 * record goes with the server's word of it. */
export function tipsStood(): string | null {
  try {
    const first = localStorage.getItem(FIRST_TIP_RECORD)
    return (
      (localStorage.getItem(EARLY_TIP_STORE) ?? '') +
      (first ? `\n${first}` : '')
    )
  } catch {
    return null
  }
}

/**
 * A tip press the tip bar takes before the money layer's controller is
 * ready (its code loads after the page). The press is recorded at once and
 * shown as taken; the bar hands it to the controller once, through its own
 * press path, when the controller is ready (`take`), and only for the line
 * and the amount the button stated (else `miss`), and only in the session
 * it was made in (another pair by then: dropped and missed). It is dropped:
 * - after `EARLY_PRESS_LIMIT_MS`, and then `missed` is true until the next
 *   press, so the bar can say nothing was sent;
 * - on a path change, when the page is hidden, and when a sheet opens.
 * A second press while one is recorded does nothing.
 */
export function useEarlyPress<Line>() {
  const recorded = useRef<EarlyPress<Line> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [pending, setPending] = useState(false)
  // Whether a press was not sent, and `'earlier'` when a tip of its reader
  // had no result as it was made: the words then do not say that nothing
  // was sent, since that tip may have gone through.
  const [missed, setMissed] = useState<boolean | 'earlier' | 'wallet'>(false)
  /** The bar knows if it was an earlier tip or only a changed wallet. */
  const earlier = useRef<
    ((press: EarlyPress<unknown>) => boolean | 'wallet') | null
  >(null)
  const mark = useCallback((press?: EarlyPress<unknown> | null) => {
    const reason = press && earlier.current?.(press)
    setMissed(reason === 'wallet' ? 'wallet' : reason ? 'earlier' : true)
  }, [])

  const drop = useCallback(
    (miss = false) => {
      clearTimeout(timer.current)
      const press = recorded.current
      if (!press) return
      recorded.current = null
      setPending(false)
      if (miss) mark(press)
    },
    [mark]
  )

  /** Records a press; false when one is already recorded. `at` is when
   * it was made: a press the shell held before the page scripts ran
   * (shell/earlyTip.ts) counts its limit from then, and one already past
   * it is a miss at once. `stood` is what `tipsStood` gave at its click and
   * `down` as it went down (left out: the same read); without one of them
   * nobody knows, and the press is not sent. */
  const record = useCallback(
    (
      line: Line,
      cents: number,
      pair: string | null,
      at = Date.now(),
      stood: string | null = null,
      down: string | null = stood
    ) => {
      if (recorded.current) return false
      const left = EARLY_PRESS_LIMIT_MS - (Date.now() - at)
      if (left <= 0) {
        setMissed(true)
        return false
      }
      recorded.current = { at, line, cents, pair, stood, down }
      setPending(true)
      setMissed(false)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => drop(true), left)
      return true
    },
    [drop]
  )

  /** The recorded press, once, if it is still in time and was made in
   * the session (`pair`) the money layer answers for now; else null. */
  const take = useCallback(
    (pair: string | null): EarlyPress<Line> | null => {
      const press = recorded.current
      if (!press) return null
      const refused =
        Date.now() - press.at > EARLY_PRESS_LIMIT_MS || press.pair !== pair
      drop(refused)
      return refused ? null : press
    },
    [drop]
  )

  /** The session (pair) the waiting press was made in, or undefined when
   * no press waits: read from the record itself, never from a render. */
  const waitingPair = useCallback(
    (): string | null | undefined => recorded.current?.pair,
    []
  )

  const clearMissed = useCallback(() => setMissed(false), [])
  /** A press taken but not sent (another amount or line by then): the bar
   * says nothing was sent, or, for `press` with an earlier tip, that no
   * new tip was. */
  const miss = mark

  // A path change: the press was for the page the reader left.
  const pathname = usePathname()
  const lastPath = useRef(pathname)
  useEffect(() => {
    if (pathname === lastPath.current) return
    lastPath.current = pathname
    drop()
  }, [pathname, drop])

  // The page is hidden (another tab, another app, leaving), or a sheet
  // opens over the bar: the reader moved on.
  useEffect(() => {
    const onHide = () => drop()
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') drop()
    }
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', onVisibility)
    let open = sheetStack.get().filter((entry) => entry.open).length
    const stop = sheetStack.subscribe(() => {
      const now = sheetStack.get().filter((entry) => entry.open).length
      if (now > open) drop()
      open = now
    })
    return () => {
      window.removeEventListener('pagehide', onHide)
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
      clearTimeout(timer.current)
    }
  }, [drop])

  return {
    pending,
    missed,
    record,
    take,
    drop,
    miss,
    earlier,
    clearMissed,
    waitingPair,
  }
}
