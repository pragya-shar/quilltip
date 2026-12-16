// The quick-tips sheet's stand-in (see pocketSheets.ts).
import { Button } from '../../../system/components/Button'
import type { SheetBodyProps } from '../../../shell/sheets/types'
import { setUpQuickTipsHere } from './payments'

type Props = {
  need?: { cents: number; display: string }
  verb?: 'set-up' | 'renew'
}

export default function QuickTipsStandIn({
  props,
  close,
}: SheetBodyProps<Props>) {
  return (
    <div data-fixture="quick-tips" data-props={JSON.stringify(props ?? {})}>
      <p>Quick tips are on for this device.</p>
      <Button
        variant="primary"
        block
        onClick={() => {
          setUpQuickTipsHere()
          close()
        }}
      >
        Back to your tip
      </Button>
    </div>
  )
}
