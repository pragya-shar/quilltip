import type { SheetBodyProps } from '../../../shell/sheets/types'

/**
 * A stand-in for the body of the Pocket's receipt sheet ('pocket-receipt',
 * declared in shell/sheets): the fixture build loads it in place of the
 * real body, and it names the item it got.
 */
export default function ReceiptStandIn({
  props,
}: SheetBodyProps<{ item?: { id: string } } | undefined>) {
  return (
    <p data-receipt-item={props?.item?.id ?? ''}>
      Receipt for {props?.item?.id ?? 'nothing'}
    </p>
  )
}
