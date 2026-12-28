'use client'

import type { ComponentType } from 'react'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { servicesInstalled } from '../services'
import type { FirstTipProps } from './FirstTip'
import FirstTipBody from './FirstTipBody'

let LiveBridge: ComponentType | null = null

/**
 * The first-tip sheet as the sheet stack loads it (shell/sheets/newcomer,
 * which asks for the live services' hand-over from React, `load`, at the
 * same time as this code; null with the first tip off): the sheet's code
 * and the bridge's arrive together, so a bridge that does not load is the
 * sheet's failure: the sheet says so, and Try again loads both afresh. (A
 * bridge loaded on its own, as a part of the sheet, would keep its failure
 * until a reload.)
 */
export async function loadFirstTipSheet(
  load: (() => Promise<{ default: ComponentType }>) | null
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
