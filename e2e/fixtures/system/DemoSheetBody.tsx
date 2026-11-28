import type { SheetBodyProps } from '../../../shell/sheets'
import { sheetStack } from '../../../shell/sheetStack'

/** A lazily loaded sheet body for the fixture. */
export default function DemoSheetBody({
  props,
  close,
}: SheetBodyProps<{ amount?: string }>) {
  return (
    <div>
      <p>Loaded on demand{props?.amount ? ` for ${props.amount}` : ''}.</p>
      <button
        type="button"
        className="qt-button"
        data-variant="primary"
        onClick={close}
      >
        Done
      </button>
      <button
        type="button"
        className="qt-button"
        data-variant="secondary"
        onClick={() => sheetStack.open('demo-inner')}
      >
        Open another sheet
      </button>
    </div>
  )
}
