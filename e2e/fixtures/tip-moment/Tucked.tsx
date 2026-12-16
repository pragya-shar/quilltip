import { Icon } from '../../../system/components/Icon'
import { DoneIcon } from '../../../system/icons'
import type { TipMoment } from './useTipMoment'

/** The receipt once the reader has read on: one row, one tap from opening. */
export function Tucked({ tip }: { tip: TipMoment }) {
  return (
    <button
      type="button"
      className="tm-tucked"
      onClick={() => tip.setTucked(false)}
    >
      <Icon icon={DoneIcon} size={20} />
      <span>You tipped this line ${tip.amount}</span>
      <span>Receipt</span>
    </button>
  )
}
