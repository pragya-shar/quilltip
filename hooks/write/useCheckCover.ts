'use client'

import { useEffect, useRef, useState } from 'react'

/** A check with no answer for this long counts as offline: a weak network
 * says it is there and answers nothing. */
export const CHECK_ANSWER_MS = 10_000

export const offline = () =>
  typeof navigator !== 'undefined' && navigator.onLine === false

/**
 * Whether a sign-in check (`runs`) covers the draft now.
 *
 * At once, also in the middle of a word: somebody else may be at the keyboard
 * by now. But only while the check can be answered. Being offline hides no
 * draft from its writer: the cover lifts when the device is offline or no
 * answer has come in CHECK_ANSWER_MS, and the check goes on. Back online, it
 * can be answered again, and the cover is back.
 *
 * `over`: the server has ended the session, or this browser no longer holds
 * the writer's sign-in. Then no answer is missing, and nothing lifts it.
 */
export function useCheckCover(runs: boolean, over: boolean): boolean {
  // Decided in the render in which the check starts: no frame shows a draft
  // that is to be covered, or covers one that is not.
  const [phase, setPhase] = useState<'none' | 'covered' | 'open'>('none')
  const [asked, setAsked] = useState(0)
  let now = phase
  if (!runs) now = 'none'
  else if (over) now = 'covered'
  else if (phase === 'none') now = offline() ? 'open' : 'covered'
  if (now !== phase) setPhase(now)

  // From the start of the check, and again from the moment the device is back
  // online or this browser holds another sign-in to ask about.
  const since = useRef(0)
  useEffect(() => {
    if (runs) since.current = Date.now()
  }, [runs, over, asked])
  useEffect(() => {
    if (!runs || over) return
    const lift = () => setPhase('open')
    const back = () => {
      setAsked((n) => n + 1)
      setPhase('covered')
    }
    window.addEventListener('offline', lift)
    window.addEventListener('online', back)
    return () => {
      window.removeEventListener('offline', lift)
      window.removeEventListener('online', back)
    }
  }, [runs, over])
  useEffect(() => {
    if (now !== 'covered' || over) return
    const timer = window.setTimeout(
      () => setPhase('open'),
      Math.max(0, since.current + CHECK_ANSWER_MS - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [now, over, asked])

  return now === 'covered'
}
