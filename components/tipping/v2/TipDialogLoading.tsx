'use client'

import { Skeleton } from '@/components/ui/skeleton'

/**
 * Shown for a moment while the tip form and wallet code load, or (`forTab`)
 * while the form waits for the reader's tab (#701).
 */
export function TipDialogLoading({ forTab = false }: { forTab?: boolean }) {
  return (
    <div
      className="tip-v2-loading"
      data-wait={forTab ? 'tab' : undefined}
      aria-hidden
    >
      <Skeleton className="h-11 w-full" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-11 w-2/3" />
    </div>
  )
}
