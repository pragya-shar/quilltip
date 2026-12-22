'use client'

import { useLayoutEffect, useRef } from 'react'
import type { Reading } from '@/lib/addMoney/services'

type Who = Pick<Reading, 'userId' | 'address'>

/**
 * Starts a money sheet again when its reader changes before the request is
 * sent: another account, nobody, or another wallet of the same account. It
 * runs before the page is painted, so nothing reviewed for one reader is
 * shown to the next. A read that is not known yet is no change, and neither
 * is the first wallet that an account links. Once sent, a request is
 * followed by its own hash, whoever is signed in; when that ends in a
 * problem, a change since then counts.
 */
export function useReaderChange(
  reading: Who | undefined,
  unsent: boolean,
  restart: (now: Who) => void
): void {
  const reader = useRef<Who | null>(null)
  const userId = reading?.userId
  const address = reading?.address
  useLayoutEffect(() => {
    if (userId === undefined || address === undefined || !unsent) return
    const was = reader.current
    const now = { userId, address }
    reader.current = now
    if (!was?.userId) return
    if (
      was.userId !== now.userId ||
      (was.address !== null && was.address !== now.address)
    )
      restart(now)
  }, [userId, address, unsent]) // eslint-disable-line react-hooks/exhaustive-deps
}
