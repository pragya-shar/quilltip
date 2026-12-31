'use client'

import { use, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { SheetBodyProps } from '@/shell/sheets/types'
import type { View } from '../flow'
import { pageFlow } from '../pageFlow'
import { newcomerServices } from '../services'
import type { FirstTipProps } from './FirstTip'
import { OwnFirstTip } from './OwnFirstTip'

let services: ReturnType<typeof newcomerServices> | null = null
/** Loaded once per page; the sheet suspends on it the first time. A load
 * that failed is not kept: the next open asks again. */
const servicesOnce = () =>
  (services ??= newcomerServices().catch((error: unknown) => {
    services = null
    throw error
  }))

const IDLE_VIEW: View = { name: 'preparing' }

/**
 * A newcomer's first tip (declared in shell/sheets/newcomer.ts; the tip
 * bar opens it with `openFirstTip(intent)`). One decision with the line as
 * the hero: "Create a passkey and tip $1". The tap goes straight to the
 * system's passkey sheet; after it this sheet closes and the bar carries
 * the wait and the result. It comes back only when something stopped the
 * tip, and then says that nothing was sent.
 */
export default function FirstTipBody(sheet: SheetBodyProps<FirstTipProps>) {
  const live = use(servicesOnce())
  const flow = pageFlow(live)
  const view = useSyncExternalStore(flow.subscribe, flow.get, () => IDLE_VIEW)
  // Whether the reader has seen this opening: from the frame that first
  // paints it. A start's primary that is new after that came by itself, where
  // another view's button stood (./StartPress). Not from the first drawing:
  // a new press that meets another reader's ended tip gets its start in a
  // second drawing of the same frame (./OwnFirstTip), and that is its first.
  // A sheet that the tip opened came by itself, with all that it shows.
  const sheetDrawn = useRef(sheet.props?.byItself === true)
  useLayoutEffect(() => {
    if (sheetDrawn.current) return
    const frame = requestAnimationFrame(() => {
      sheetDrawn.current = true
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  return (
    <OwnFirstTip
      {...sheet}
      live={live}
      flow={flow}
      view={view}
      sheetDrawn={sheetDrawn}
    />
  )
}
