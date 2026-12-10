'use client'

import { Suspense, useMemo, useRef, useState } from 'react'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { BodyCommitted, SheetLoadBoundary } from '../sheets/SheetLoadBoundary'
import { forgetPocket, lazyPocketContent, preloadPocket } from './loadPocket'

/**
 * The balance's content inside the sheet or the panel: a figure-shaped
 * placeholder while it loads, and "This did not load" with Try again if it
 * fails. A failure stays inside the overlay; the page is never replaced.
 */
export function PocketBody() {
  const [attempt, setAttempt] = useState(0)
  const committed = useRef(false)
  const retried = useRef(false)
  // Whether this attempt's code arrived: told by the same load the content
  // waits on, before React draws it. (A failed load forgets itself.)
  const arrived = useRef(false)
  useMemo(() => {
    void attempt
    arrived.current = false
    preloadPocket().then(
      () => {
        arrived.current = true
      },
      () => {}
    )
  }, [attempt])
  const Content = lazyPocketContent()
  return (
    <SheetLoadBoundary
      key={attempt}
      sheet="pocket"
      bodyCommitted={() => committed.current}
      loadFailed={() => !arrived.current}
      retryOnce={() => !retried.current && (retried.current = true)}
      onRetry={() => {
        forgetPocket()
        committed.current = false
        setAttempt((n) => n + 1)
      }}
    >
      <Suspense
        fallback={
          <div className="qt-pocket" aria-busy="true">
            <MoneyFigure value={null} status="loading" size="xl" />
          </div>
        }
      >
        <Content />
        <BodyCommitted
          onCommit={() => {
            committed.current = true
          }}
        />
      </Suspense>
    </SheetLoadBoundary>
  )
}
