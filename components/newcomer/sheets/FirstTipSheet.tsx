'use client'

import type { ComponentType } from 'react'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { servicesInstalled } from '../services'
import FirstTipBody, { type FirstTipProps } from './FirstTip'

/** The live services' hand-over from React: only built in with the first
 * tip on (a build constant). */
const loadBridge =
  process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'
    ? () => import('../live/LiveBridge')
    : null

let LiveBridge: ComponentType | null = null

/**
 * The first-tip sheet as the sheet stack loads it (shell/sheets/newcomer):
 * the sheet's code and the bridge's arrive together, so a bridge that does
 * not load is the sheet's failure: the sheet says so, and Try again loads
 * both afresh. (A bridge loaded on its own, as a part of the sheet, would
 * keep its failure until a reload.)
 */
export async function loadFirstTipSheet(
  load: (() => Promise<{ default: ComponentType }>) | null = loadBridge
): Promise<{ default: typeof FirstTipSheet }> {
  if (load && !LiveBridge) LiveBridge = (await load()).default
  return { default: FirstTipSheet }
}

/**
 * The first-tip sheet: its body, and the live services' hand-over from
 * React when no fixture installed its own.
 */
export default function FirstTipSheet(body: SheetBodyProps<FirstTipProps>) {
  const Bridge = LiveBridge
  return (
    <>
      {servicesInstalled() || !Bridge ? null : <Bridge />}
      <FirstTipBody {...body} />
    </>
  )
}
