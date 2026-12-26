'use client'

import { useCallback, useEffect, useRef } from 'react'
import { askNetwork } from '@/lib/pocket/askNetwork'
import type { AddMoneyServices, SentRequest } from '@/lib/addMoney/services'

/**
 * Whether a request that the network did not take went through all the
 * same: another tab can have sent the very same one. Asked until the
 * network answers, and only while the sheet is open: a sheet that is gone,
 * also one closed before the question, asks nothing more.
 */
export function useWentThrough(services: AddMoneyServices) {
  const gone = useRef(false)
  /** The way to end the asking under way. */
  const end = useRef<(() => void) | null>(null)
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      end.current?.()
    }
  }, [])
  return useCallback(
    (sent: SentRequest) =>
      new Promise<boolean>((resolve) => {
        if (gone.current) return resolve(false)
        const stop = askNetwork(
          () => services.requestNow(sent),
          false,
          (now) => resolve(now === 'paid')
        )
        end.current = () => {
          stop()
          resolve(false)
        }
      }),
    [services]
  )
}
