'use client'

import { usePocketSource } from '@/lib/pocket/source'
import type { BalanceView } from '@/lib/pocket/types'
import { useStopOthers } from '@/lib/pocket/useStopOthers'
import { OtherDevicesPart } from './OtherDevicesPart'

const noStop = () => null

/**
 * Quick tips off on the reader's other devices (`lib/pocket/stopOthers.ts`),
 * for a balance of practice money, where the list of devices is not shown:
 * the reader who loses a phone turns its quick tips off from here. One line
 * and one quiet press, only once another device was seen to be able to tip;
 * free, with nothing to approve.
 */
export function OtherDevices({ balance }: { balance: BalanceView }) {
  const source = usePocketSource()
  const stop = (source.useStopKeys ?? noStop)()
  const { view, press } = useStopOthers(balance.otherKeys ?? null, stop)
  return view ? <OtherDevicesPart view={view} onPress={press} /> : null
}
