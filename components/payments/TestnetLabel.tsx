import { cn } from '@/lib/utils'
import { TESTNET_LABEL, TESTNET_LABEL_DETAIL } from '@/lib/copy/testnet-label'
import './testnet-label.css'

/**
 * "Stellar testnet" beside a payment heading or amount. One per surface;
 * `detail` adds "Practice funds only" where a reader first meets
 * an amount. `id` lets the control that offers a tip name the label as its
 * description (#691).
 */
export function TestnetLabel({
  detail = false,
  className,
  id,
}: {
  detail?: boolean
  className?: string
  id?: string
}) {
  return (
    <span id={id} className={cn('pay-network', className)}>
      <span className="pay-network-name">{TESTNET_LABEL}</span>
      {detail ? (
        <span className="pay-network-detail">{TESTNET_LABEL_DETAIL}</span>
      ) : null}
    </span>
  )
}
