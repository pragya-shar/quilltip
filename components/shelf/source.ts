'use client'

import { createContext, useContext } from 'react'
import type { KeptView, ShelfTipsView, YouMark } from './types'

/**
 * Where the Shelf reads what is not in this browser: one seam, so the live
 * sources and a fixture are interchangeable.
 *
 * - `useAuth`: who is here.
 * - `useTips`: the reader's tips (the money layer's reader activity).
 * - `useKept`, `removeKept`, `restoreKept`: lines kept on the account.
 * - `useYou`: the signed-in person's name and avatar, for the way to You
 *   (undefined while it loads).
 *
 * The reading places come from this browser (`places.ts`), not from here.
 */
export type ShelfSource = {
  useAuth(): 'loading' | 'signed-out' | 'signed-in'
  useTips(signedIn: boolean): ShelfTipsView
  useKept(signedIn: boolean): KeptView
  useYou(signedIn: boolean): YouMark | null | undefined
  useRemoveKept(): {
    remove(id: string): Promise<void>
    restore(id: string): Promise<void>
  }
}

export const ShelfSourceContext = createContext<ShelfSource | null>(null)

export function useShelfSource(): ShelfSource {
  const source = useContext(ShelfSourceContext)
  if (!source) throw new Error('The Shelf needs a ShelfSourceContext provider')
  return source
}
