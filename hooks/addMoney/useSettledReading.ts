import { useRef } from 'react'
import { settleReading } from '@/lib/addMoney/devices'
import type { Reading } from '@/lib/addMoney/services'

/** The reading with this device's quick tips as last read
 * (`settleReading`): a read in progress changes nothing. */
export function useSettledReading(
  reading: Reading | undefined
): Reading | undefined {
  const last = useRef<Reading | null>(null)
  if (!reading) return reading
  const settled = settleReading(last.current, reading)
  if (settled.device !== null) last.current = settled
  return settled
}
