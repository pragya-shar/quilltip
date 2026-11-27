import { Sheet } from '../../../system/components/Sheet'
import type { SheetComponentProps } from '../../../shell/sheetRegistry'

/** A stand-in for the Pocket's receipt sheet: it names the item it got. */
export function ReceiptStandIn({
  open,
  onClose,
  props,
}: SheetComponentProps<{ item?: { id: string } }>) {
  return (
    <Sheet open={open} onClose={onClose} title="Receipt">
      <p data-receipt-item={props?.item?.id ?? ''}>
        Receipt for {props?.item?.id ?? 'nothing'}
      </p>
    </Sheet>
  )
}
