'use client'

import { Icon, type IconGlyph } from '@/system/components/Icon'

/**
 * A toolbar control in the system's icon button form that can say it does
 * nothing now (`aria-disabled`), with the reason in its name. The system's
 * IconButton sets `aria-disabled` only while loading.
 */
export function ToolButton({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: IconGlyph
  label: string
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className="qt-icon-button qt-write__tool"
      data-variant="plain"
      aria-label={label}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) onClick()
      }}
    >
      <Icon icon={icon} size={24} />
    </button>
  )
}
