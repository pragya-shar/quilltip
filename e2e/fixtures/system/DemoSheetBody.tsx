import { useState } from 'react'
import type { SheetBodyProps } from '../../../shell/sheets'
import { sheetStack } from '../../../shell/sheetStack'

/** A lazily loaded sheet body for the fixture. */
export default function DemoSheetBody({
  props,
  close,
}: SheetBodyProps<{ amount?: string }>) {
  const [step, setStep] = useState(1)
  return (
    <div>
      <p>Loaded on demand{props?.amount ? ` for ${props.amount}` : ''}.</p>
      <p>Step {step}</p>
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
      {/* A sheet's own steps, by state: Back closes the sheet, not a step. */}
      <button
        type="button"
        className="qt-button"
        data-variant="secondary"
        onClick={() => setStep((n) => n + 1)}
      >
        Next step
      </button>
      {/* An action that closes the sheet and leaves the page at once. */}
      <button
        type="button"
        className="qt-button"
        data-variant="secondary"
        onClick={() => {
          close()
          window.location.assign('/shelf')
        }}
      >
        Done, then go to the Shelf
      </button>
    </div>
  )
}
