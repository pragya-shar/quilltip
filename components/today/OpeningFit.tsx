'use client'

import { useLayoutEffect } from 'react'
import { fitOpening, FITTED } from './fitOpening'

/**
 * Fits the opening when the page did not: on an arrival from inside the
 * app, React adds the opening without running its inline script. Runs
 * before the browser paints, so nothing moves; refits when the width
 * changes (a rotation reflows the page anyway); and clears the level when
 * Today goes, so no other visit inherits it. On a full load the inline
 * script fitted this opening before the first paint, and that stands. The
 * cleanup also forgets that fit, so an effect that runs again (React's
 * StrictMode in development) fits again instead of leaving no level.
 */
export function OpeningFit() {
  useLayoutEffect(() => {
    const article = document.getElementById('today-title')?.closest('article')
    if (!article) return
    const fitted = (window as unknown as Record<string, WeakSet<Element>>)[
      FITTED
    ]
    if (!fitted?.has(article)) fitOpening(article)
    let width = innerWidth
    const onResize = () => {
      if (innerWidth === width) return
      width = innerWidth
      fitOpening(article)
    }
    addEventListener('resize', onResize)
    return () => {
      removeEventListener('resize', onResize)
      fitted?.delete(article)
      document.documentElement.removeAttribute('data-today-fit')
    }
  }, [])
  return null
}
