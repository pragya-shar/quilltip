'use client'

import '../money/addMoney.css'
import type { SheetBodyProps } from '@/shell/sheets/types'
import type { Money } from '@/lib/payments/types'
import { QuickTipsFlow } from '../money/QuickTipsFlow'
import { TurnOffFlow } from '../money/TurnOffFlow'
import { useAddMoneyServices } from '../money/services'

export type QuickTipsProps = {
  /** The tip the reader wanted, when a tip opened the sheet. */
  need?: Money
  /** The server refused the last tip for the approval's limit. */
  limitReached?: boolean
  /** The title's verb, read before the sheet opened. */
  verb?: 'set-up' | 'renew'
  /** Turning quick tips off for one device instead (from Balance). */
  off?: { keyId: number; here: boolean }
} | null

/**
 * The quick tips sheet's body (shell/sheets/pocket.ts): set up or renew
 * quick tips on this device, or, with `off`, turn them off for one device.
 * One body for both, so the shell declares one sheet.
 */
export default function QuickTipsSheet({
  props,
  close,
}: SheetBodyProps<QuickTipsProps>) {
  const loaded = useAddMoneyServices()
  if (loaded.status === 'failed')
    return (
      <p className="qt-add__body">
        This did not load. Check your connection, then try again.
      </p>
    )
  if (loaded.status === 'loading')
    return <p className="qt-add__body qt-add__status">Checking this device.</p>
  if (props?.off)
    return (
      <>
        <h3 className="qt-add__heading">
          Turn off quick tips on {props.off.here ? 'this' : 'another'} device
        </h3>
        <TurnOffFlow
          services={loaded.services}
          keyId={props.off.keyId}
          device={props.off.here ? 'this' : 'that'}
          close={close}
        />
      </>
    )
  return (
    <>
      <QuickTipsFlow
        services={loaded.services}
        heading={`${props?.verb === 'renew' ? 'Renew' : 'Set up'} quick tips on this device`}
        tip={props?.need ?? null}
        limitReached={props?.limitReached ?? false}
        close={close}
      />
    </>
  )
}
