import { TestnetLabel } from '@/components/payments/TestnetLabel'
import { XlmAmount } from '@/components/payments/XlmAmount'
import { TAB_TIP_DIALOG } from '@/lib/copy/tab'
import { Unseen } from './Unseen'

/**
 * The tab's free amount with its testnet label, for the ready section and
 * its placeholder alike: the same elements in the same order, so the two
 * wrap the same way (#701). The amount carries the network beside it (#676).
 */
export function TabFreeWords({
  free,
  unseen = false,
}: {
  free: string | null
  unseen?: boolean
}) {
  const words = (
    <>
      {free !== null ? <XlmAmount amount={free} /> : null} {TAB_TIP_DIALOG.free}
    </>
  )
  return (
    <span className="tip-tab-free">
      <span>{unseen ? <Unseen>{words}</Unseen> : words}</span>
      <TestnetLabel className={unseen ? 'tip-tab-unseen-label' : undefined} />
    </span>
  )
}
