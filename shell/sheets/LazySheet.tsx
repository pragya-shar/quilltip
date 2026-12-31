'use client'

import {
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Sheet } from '@/system/components/Sheet'
import { Skeleton } from '@/system/components/Skeleton'
import { declaredSheet } from '.'
import { KeptBody } from './KeptBody'
import {
  forgetSheet,
  lazySheetBody,
  loadedSheetBody,
  preloadSheet,
} from './loadSheet'
import { BodyCommitted, SheetLoadBoundary } from './SheetLoadBoundary'
import {
  FIRST_OPEN_WAIT_MS,
  holdPressedLook,
  sheetOpener,
} from './pressedOpener'
import { belongsToAccount, useSheetOwner } from './sheetOwner'
import { KeptAnswers } from './useKeptAnswer'
import { holdPresses } from '@/system/pressGuard'

export { FIRST_OPEN_WAIT_MS }

/**
 * A declared sheet, with its title (so focus lands on it, as on every
 * sheet) and its body in the same frame: a body whose code has arrived is
 * drawn at once; on a first open the sheet waits for the code, up to
 * FIRST_OPEN_WAIT_MS (the control that opened it keeps its pressed look
 * meanwhile), and then draws a placeholder while it loads inside.
 * These boundaries sit inside the overlay, never above reading content.
 *
 * A sheet of an account (./sheetOwner) shows nothing of it while the page asks
 * again whether that sign-in still stands: a title that names nothing, and a
 * placeholder for the body, which stays as it is out of the page. That lasts
 * until the body's own reads have answered again (./useKeptAnswer). It closes
 * when the account is gone, as the reader's own Close does, with no word of it
 * in the closing sheet.
 */
export function LazySheet({
  id,
  openingKey,
  open,
  onClose,
  props,
}: {
  id: string
  openingKey: number
  open: boolean
  onClose: () => void
  props: unknown
}) {
  const [attempt, setAttempt] = useState(0)
  const [footer, setFooter] = useState<HTMLDivElement | null>(null)
  // Whether this attempt's body has been on screen: before that, it can
  // have sent nothing (SheetLoadBoundary says so only then).
  const committed = useRef(false)
  // The code did not arrive: forgotten when the sheet closes, so the next
  // open loads afresh. One try by itself per open.
  const loadFailed = useRef(false)
  const retried = useRef(false)
  useEffect(
    () => () => {
      if (loadFailed.current) forgetSheet(id)
    },
    [id]
  )
  const [waited, setWaited] = useState(() => Boolean(loadedSheetBody(id)))
  // Before the next paint, so no frame shows neither the press nor the
  // sheet.
  useLayoutEffect(() => {
    if (waited) return
    let live = true
    // Nothing covers the page while the sheet waits: pointer presses on it
    // do nothing for the wait (system/pressGuard), so a doubled tap never
    // lands on a control beside the opener. Keyboard and assistive presses
    // still work, and the sheet's own presses pass once it opens.
    holdPresses(FIRST_OPEN_WAIT_MS)
    // The press that opened the sheet keeps its pressed look until the
    // sheet draws, so the wait never reads as a press that did nothing.
    const release = holdPressedLook(sheetOpener())
    const done = () => {
      release()
      if (live) setWaited(true)
    }
    const timer = setTimeout(done, FIRST_OPEN_WAIT_MS)
    preloadSheet(id)?.then(done, done)
    return () => {
      live = false
      release()
      clearTimeout(timer)
    }
  }, [id, waited])
  // Chosen once per load attempt, when the wait ends: a body first drawn
  // through its lazy component keeps that component when the code has
  // arrived. A new component on a later render (the close) would draw the
  // body afresh, running its opening effects inside a closing sheet. Try
  // again (`attempt`) chooses anew.
  const Body = useMemo(() => {
    void attempt
    return waited ? (loadedSheetBody(id) ?? lazySheetBody(id)) : null
  }, [id, attempt, waited])
  const owner = useSheetOwner(id, open, onClose)
  const [keptAnswers, setKeptAnswers] = useState(0)
  const away = owner !== 'here' || keptAnswers > 0
  const declaration = declaredSheet(id)
  if (!declaration) return null
  const title =
    typeof declaration.title === 'function'
      ? declaration.title(away ? null : props)
      : declaration.title
  const body = Body ? (
    <>
      <Body
        props={props}
        close={onClose}
        open={open}
        openingKey={openingKey}
        // Outside the body, so it leaves here.
        footer={away ? null : footer}
      />
      <BodyCommitted
        onCommit={() => {
          committed.current = true
        }}
      />
    </>
  ) : null
  return (
    <Sheet
      open={open && waited}
      onClose={onClose}
      title={title}
      hideTitle={declaration.hideTitle}
      description={declaration.description}
      actions={declaration.footer && <div ref={setFooter} />}
    >
      {/* Nothing in the body until the wait ends: no hidden placeholder,
          and no lazy body suspending while the code may still arrive. */}
      {body ? (
        <SheetLoadBoundary
          key={attempt}
          sheet={id}
          afterSend={declaration.afterSend}
          bodyCommitted={() => committed.current}
          // A body whose code arrived is in `loaded` before React draws it.
          loadFailed={() => !loadedSheetBody(id)}
          onLoadFailed={() => {
            loadFailed.current = true
          }}
          retryOnce={() => !retried.current && (retried.current = true)}
          onRetry={() => {
            forgetSheet(id)
            committed.current = false
            loadFailed.current = false
            setAttempt((n) => n + 1)
          }}
        >
          <Suspense
            fallback={
              <div
                className="qt-sheet-loading"
                aria-busy="true"
                aria-label="Loading"
              >
                <Skeleton width="70%" />
                <Skeleton width="45%" />
                <Skeleton shape="block" height="3.5rem" />
              </div>
            }
          >
            {belongsToAccount(id) ? (
              <KeptAnswers.Provider value={setKeptAnswers}>
                <KeptBody
                  away={away}
                  checking={owner !== 'here'}
                  footer={footer}
                >
                  {body}
                </KeptBody>
              </KeptAnswers.Provider>
            ) : (
              body
            )}
          </Suspense>
        </SheetLoadBoundary>
      ) : null}
    </Sheet>
  )
}
