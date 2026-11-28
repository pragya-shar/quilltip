import { TESTNET_LABEL } from '@/lib/copy/testnet-label'
import '@/components/payments/testnet-label.css'

/** The article tip button's words. */
export const TIP_ARTICLE_LABEL = 'Tip article'

const pulse = 'skeleton animate-pulse bg-primary/10'

/**
 * The tip area while it loads: the "Tip article" button and its testnet
 * label, drawn with the classes and the words of the loaded ones, with the
 * words hidden (`invisible` keeps their size). So each placeholder has the
 * size of the thing it stands for at every width and text size, and nothing
 * below the tip area moves when they arrive (#691).
 */
export function TipButtonSkeleton() {
  return (
    <>
      <span
        aria-hidden
        className={`tip-trigger-placeholder inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-[var(--ui-radius)] border border-transparent px-4 py-2 font-ui text-sm font-medium ${pulse}`}
      >
        <span className="invisible size-4 shrink-0" />
        <span className="invisible">{TIP_ARTICLE_LABEL}</span>
      </span>
      <span aria-hidden className="pay-network tip-offer-network">
        <span className={`pay-network-name rounded-md ${pulse}`}>
          <span className="invisible">{TESTNET_LABEL}</span>
        </span>
      </span>
    </>
  )
}
