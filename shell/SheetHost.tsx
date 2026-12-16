'use client'

import { focusArrival } from '@/system/focusRescue'
import { holdPresses } from '@/system/pressGuard'
import {
  FIRST_OPEN_WAIT_MS,
  holdPressedLook,
  sheetOpener,
} from './sheets/pressedOpener'
import { Button } from '@/system/components/Button'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'
import { watchInputModality } from '@/system/inputModality'
import {
  MODAL_ENTRY_EVENT,
  modalDepth,
  modalHistory,
} from '@/system/modalHistory'
import {
  isAddressInView,
  noteLeaving,
  settleAddressInView,
  settleLeaving,
} from './address'
import { appHistory } from './appHistory'
import { firstPage } from './firstPage'
import { PocketBodyPart, PocketPanelPart } from './pocket/pocketFrame'
import { SheetLayerPart } from './sheetLayerPart'
import { preloadWhenIdle } from '@/system/lazyPart'
import { sheetStack } from './sheetStack'
import { useSheets } from './useSheets'
import { useWide } from './useWide'

// Reading faces upgrade on a later navigation, once a face is ready.
let faceUpgrade: typeof import('@/system/readingFaceUpgrade') | undefined

/**
 * Renders the sheet stack, mounted once in the shell beside the content.
 * Each entry stays mounted through its exit animation. On a desktop the
 * Pocket is a right panel instead of a sheet.
 */
export function SheetHost() {
  const entries = useSheets()
  const wide = useWide()
  // Mounted once with the shell: from now on, pages arrive by navigation.
  useEffect(() => firstPage.markShown(), [])
  // What opens a sheet can tell whether anything will draw it.
  useEffect(() => sheetStack.attachHost(), [])
  // From the first page on, so the press that opens the first sheet is
  // known (Safari focuses no pressed control: the sheet's opener).
  useEffect(() => watchInputModality(), [])
  // The balance's frame is not in the first load; it loads when idle.
  useEffect(() => {
    const layer = preloadWhenIdle(SheetLayerPart)
    const panel = preloadWhenIdle(PocketPanelPart)
    const body = preloadWhenIdle(PocketBodyPart)
    return () => {
      layer()
      panel()
      body()
    }
  }, [])
  // A change of path after the first page is an in-app navigation.
  const pathname = usePathname()
  const firstPath = useRef(pathname)
  const lastPath = useRef(pathname)
  // How many sheet entries above its page the browser is on (0: the page).
  const depth = useRef(0)
  useEffect(() => {
    // A page loaded on a sheet's history entry (a reload) steps off it.
    modalHistory()?.settle()
    depth.current = modalDepth(window.history.state)
    // Back that stays on this page closes a sheet (system/modalHistory.ts):
    // it leaves no page, so where the header's back goes is unchanged. It
    // moves the browser between the page's entries, by the change of depth,
    // so a later push or replace is read from where the browser is.
    const onPop = (event: PopStateEvent) => {
      const next = modalDepth(event.state)
      // Back or Forward to another page: the person is leaving this one
      // (shell/address.ts). A step between one page's entries is not.
      if (window.location.pathname !== lastPath.current) {
        noteLeaving()
        appHistory.popstate()
      } else {
        // A step on this page ends any navigation still loading: the
        // router restores this page, so the person stays.
        settleLeaving({ stayed: true })
        appHistory.step(next - depth.current)
      }
      depth.current = next
    }
    window.addEventListener('popstate', onPop, true)
    // A sheet's own entry is at this page: the app's history counts it, so
    // the next replace of the address stays a replace.
    const onEntry = () => {
      appHistory.sync(window.history.length)
      depth.current = modalDepth(window.history.state)
    }
    window.addEventListener(MODAL_ENTRY_EVENT, onEntry)
    return () => {
      window.removeEventListener('popstate', onPop, true)
      window.removeEventListener(MODAL_ENTRY_EVENT, onEntry)
    }
  }, [])
  // The reading faces: loaded under their second names when idle, and put
  // first at a change of page, before it paints, while no sheet or panel
  // is on screen (system/readingFaceUpgrade.ts).
  const sheetsOnScreen = useRef(entries.length > 0)
  sheetsOnScreen.current = entries.length > 0
  // A change of the address inside the view (shell/address.ts) is no change
  // of page: no face switch, no closing of the sheets.
  useLayoutEffect(() => {
    // A change of path: a navigation that was leaving has arrived. Here,
    // before the new page's effects run, so none of them sees the flag of
    // the page that was left (hooks/write/useDraft.ts). A rename is no
    // arrival: a tap just before it commits is still loading.
    if (pathname !== lastPath.current && !isAddressInView(pathname))
      settleLeaving()
    faceUpgrade?.upgradeAtPageChange(
      pathname !== lastPath.current && !isAddressInView(pathname),
      sheetsOnScreen.current
    )
  }, [pathname])
  useEffect(() => {
    if (faceUpgrade) return faceUpgrade.prepareReadingFaces()
    let active = true
    const prepare = () => {
      void import('@/system/readingFaceUpgrade').then(
        (module) => {
          if (!active) return
          faceUpgrade = module
          module.prepareReadingFaces()
        },
        () => {} // The page keeps its current font if the chunk is unavailable.
      )
    }
    if (document.readyState === 'complete') prepare()
    else window.addEventListener('load', prepare, { once: true })
    return () => {
      active = false
      window.removeEventListener('load', prepare)
    }
  }, [pathname])
  useEffect(() => {
    const sameView = isAddressInView(pathname)
    settleAddressInView()
    if (pathname !== firstPath.current && !sameView) firstPage.markNavigated()
    // A new place in the app, reached without a full load: focus where a
    // full load would put a screen reader, once the new page has drawn.
    if (pathname !== lastPath.current && !sameView)
      requestAnimationFrame(() => focusArrival())
    // A replace at the same history length: the same entry, a new path.
    appHistory.arrive(pathname, window.history.length)
    depth.current = modalDepth(window.history.state)
    // The place changed: sheets over the old one close.
    if (pathname !== lastPath.current && !sameView) sheetStack.closeAll()
    lastPath.current = pathname
  }, [pathname])
  // Drawing a sheet is not in the first load: the layer loads when the
  // page is idle, when an opener is pointed at or focused (warmSheet), or
  // with the first sheet. The history and focus rules above are here from
  // the first paint.
  const layer = SheetLayerPart.useStatus()
  // While the sheet layer's code is on its way, nothing covers the page: as
  // on a first open (shell/sheets/LazySheet.tsx), pointer presses on it do
  // nothing and the opener keeps its pressed look, until the layer draws.
  const waitingForLayer =
    entries.length > 0 && layer !== 'ready' && layer !== 'failed'
  useLayoutEffect(() => {
    if (!waitingForLayer) return
    holdPresses(FIRST_OPEN_WAIT_MS)
    const again = setInterval(
      () => holdPresses(FIRST_OPEN_WAIT_MS),
      FIRST_OPEN_WAIT_MS / 2
    )
    const release = holdPressedLook(sheetOpener())
    return () => {
      clearInterval(again)
      // After the commit: the sheet that now draws takes its own hold in
      // the same commit (LazySheet), so the opener never loses its look.
      queueMicrotask(release)
    }
  }, [waitingForLayer])
  const retry = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  const layerFailed = layer === 'failed' && entries.length > 0
  useEffect(() => {
    if (layerFailed) retry.current?.focus({ preventScroll: true })
  }, [layerFailed])
  if (entries.length === 0) return null
  // The layer's code did not load after its retries: the press that asked
  // for a sheet is answered, never swallowed.
  if (layerFailed)
    return (
      <div className="qt-sheet-unloaded" role="alert">
        <p>This did not load.</p>
        <Button
          ref={retry}
          variant="primary"
          onClick={() => SheetLayerPart.preload()}
        >
          Try again
        </Button>
        <Button variant="quiet" onClick={() => sheetStack.closeAll()}>
          Close
        </Button>
      </div>
    )
  return <SheetLayerPart.Part entries={entries} wide={wide} />
}
