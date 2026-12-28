import { useSyncExternalStore } from 'react'
import type { PocketProps } from '@/shell/pocket/tipsToYou'
import { sheetStack } from '@/shell/sheetStack'

const askedBySheet = () =>
  (sheetStack.get().find((entry) => entry.id === 'pocket' && entry.open)
    ?.props as PocketProps | undefined) ?? null
const askedByNobody = () => null

/** What the open balance was asked to open at, by its opener. */
export const useAsked = (): PocketProps | null =>
  useSyncExternalStore(sheetStack.subscribe, askedBySheet, askedByNobody)
