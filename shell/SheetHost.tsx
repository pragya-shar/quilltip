'use client'

import { focusArrival } from '@/system/focusRescue'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'
import { Sheet } from '@/system/components/Sheet'
import { watchInputModality } from '@/system/inputModality'
import {
  MODAL_ENTRY_EVENT,
  modalDepth,
  modalHistory,
} from '@/system/modalHistory'
import { isAddressInView, settleAddressInView } from './address'
import { appHistory } from './appHistory'
import { firstPage } from './firstPage'
import { PocketBody } from './pocket/PocketBody'
import { PocketPanel } from './pocket/PocketPanel'
import { sheetFor } from './sheetRegistry'
import { declaredSheet } from './sheets'
import { LazySheet } from './sheets/LazySheet'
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
      if (window.location.pathname !== lastPath.current) appHistory.popstate()
      else appHistory.step(next - depth.current)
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
  return (
    <>
      {entries.map((entry) => {
        const close = () => sheetStack.close(entry.id)
        switch (entry.id) {
          case 'pocket':
            return wide ? (
              <PocketPanel key={entry.key} open={entry.open} onClose={close} />
            ) : (
              <Sheet
                key={entry.key}
                open={entry.open}
                onClose={close}
                title="Balance"
              >
                <PocketBody />
              </Sheet>
            )
          default: {
            // A sheet registered by loaded code, else one declared to load
            // on demand (shell/sheets), else nothing.
            const Registered = sheetFor(entry.id)
            if (Registered)
              return (
                <Registered
                  key={entry.key}
                  open={entry.open}
                  onClose={close}
                  props={entry.props}
                />
              )
            return declaredSheet(entry.id) ? (
              <LazySheet
                key={entry.key}
                id={entry.id}
                open={entry.open}
                onClose={close}
                props={entry.props}
              />
            ) : null
          }
        }
      })}
    </>
  )
}
