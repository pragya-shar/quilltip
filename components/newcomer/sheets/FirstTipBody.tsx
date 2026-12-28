'use client'

import { memo, use, useSyncExternalStore } from 'react'
import type { SheetBodyProps } from '@/shell/sheets/types'
import type { View } from '../flow'
import { pageFlow } from '../pageFlow'
import { newcomerServices } from '../services'
import { FirstTip, type FirstTipProps } from './FirstTip'

let services: ReturnType<typeof newcomerServices> | null = null
/** Loaded once per page; the sheet suspends on it the first time. A load
 * that failed is not kept: the next open asks again. */
const servicesOnce = () =>
  (services ??= newcomerServices().catch((error: unknown) => {
    services = null
    throw error
  }))

const IDLE_VIEW: View = { name: 'preparing' }

/** Once the tip goes on (`away`) the bar carries it, and this sheet closes,
 * in sight for a moment more: it keeps what it last showed. Drawn again then,
 * it offered a passkey to a reader who had just made one. */
const Shown = memo(
  FirstTip,
  (last, next) => next.view.name === 'away' && last.props === next.props
)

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
  return <Shown {...sheet} live={live} flow={flow} view={view} />
}
