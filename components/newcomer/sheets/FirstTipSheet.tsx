'use client'

import dynamic from 'next/dynamic'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { servicesInstalled } from '../services'
import FirstTipBody, { type FirstTipProps } from './FirstTip'

/** The live services' hand-over from React: only with the live services. */
const LiveBridge = dynamic(() => import('../live/LiveBridge'), { ssr: false })

/**
 * The first-tip sheet as the sheet stack loads it: its body, and the live
 * services' hand-over from React when no fixture installed its own.
 */
export default function FirstTipSheet(body: SheetBodyProps<FirstTipProps>) {
  return (
    <>
      {servicesInstalled() ? null : <LiveBridge />}
      <FirstTipBody {...body} />
    </>
  )
}
