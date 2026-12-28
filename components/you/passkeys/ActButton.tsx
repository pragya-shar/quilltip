import { Button, type ButtonVariant } from '@/system/components/Button'
import type { Act, Does } from './screens'

export function ActButton({
  act,
  onAct,
  variant = 'secondary',
  disabled = false,
}: {
  act: Act
  onAct: (does: Does) => void
  variant?: ButtonVariant
  /** Another press is being answered. */
  disabled?: boolean
}) {
  return (
    <Button
      variant={variant}
      loading={act.busy}
      unavailable={disabled && !act.busy}
      onClick={() => onAct(act.does)}
    >
      {act.label}
    </Button>
  )
}
