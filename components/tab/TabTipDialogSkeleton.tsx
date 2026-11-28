import { TestnetLabel } from '@/components/payments/TestnetLabel'
import { XlmAmount } from '@/components/payments/XlmAmount'
import { Button } from '@/components/ui/button'
import { TAB_TIP, TAB_TIP_DIALOG } from '@/lib/copy/tab'
import { formatCents } from '@/lib/tip/v2/amount'
import { Unseen } from './Unseen'

/**
 * What the dialog expects the tab section to be, from the reader's tab
 * (`getMyTab`) before the tab code loads (#701):
 * - `none`: no section (signed out, or no verified wallet);
 * - `line`: the one "no tab" line;
 * - `section`: the section ready to send, with the tab's free amount.
 */
export type TabTipPlaceholder =
  | { shape: 'none' }
  | { shape: 'line' }
  | { shape: 'section'; free: string | null }

/**
 * The tab section while it loads, in the shape it is expected to take, so
 * the wallet tip below does not move when the tab answers. The section shape
 * draws the ready section's own parts with their words unseen, the way the
 * article's tip area holds its place (#691).
 */
export function TabTipDialogSkeleton(
  props: TabTipPlaceholder & { amountCents?: number | null }
) {
  if (props.shape === 'none') return null
  if (props.shape === 'section') {
    return (
      <section className="tip-tab" data-placeholder="" aria-hidden inert>
        <div className="tip-tab-head">
          <h3 className="tip-tab-title">
            <Unseen>{TAB_TIP_DIALOG.heading}</Unseen>
          </h3>
          <span className="tip-tab-free">
            <Unseen>
              {props.free !== null ? <XlmAmount amount={props.free} /> : null}{' '}
              {TAB_TIP_DIALOG.free}
            </Unseen>
            <Unseen>
              <TestnetLabel />
            </Unseen>
          </span>
        </div>
        <p className="tip-hint">
          <Unseen>{TAB_TIP.noPrompt}</Unseen>
        </p>
        <Button type="button" className="tip-primary" tabIndex={-1}>
          <Unseen>
            {props.amountCents == null
              ? TAB_TIP_DIALOG.heading
              : TAB_TIP_DIALOG.send(formatCents(props.amountCents))}
          </Unseen>
        </Button>
      </section>
    )
  }
  return (
    <p className="tip-tab-line tip-tab-loading" role="status">
      <span className="sr-only">{TAB_TIP_DIALOG.loading}</span>
      <span aria-hidden="true" />
    </p>
  )
}
