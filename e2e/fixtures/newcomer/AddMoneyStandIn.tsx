import type { SheetBodyProps } from '../../../shell/sheets/types'

// Add money's body in this fixture (the real one needs the balance's
// services): it shows the amount it was opened for.
export default function AddMoneyStandIn({
  props,
}: SheetBodyProps<{ need?: { display: string } } | null>) {
  return (
    <p data-fixture="add-money">
      Add money stand-in{props?.need ? ` (need ${props.need.display})` : ''}
    </p>
  )
}
