'use client'

/**
 * The quick tip from the tab. Loads the tab library, wallet and payment code
 * with `import()` when it renders, so the article page's first load stays
 * free of them.
 *
 * - `layout="dialog"`: the tip dialog's "from your tab" section, sending the
 *   dialog's amount (`TabTipDialogProps`).
 * - otherwise: the standalone quick tip with its own presets
 *   (`TabTipActionProps`).
 */
import { lazy, Suspense } from 'react'
import dynamic from 'next/dynamic'
import { TabSkeleton } from './TabSkeleton'
import { TabTipDialogSkeleton } from './TabTipDialogSkeleton'
import type { TabTipActionProps } from './TabTipAction'
import type { TabTipDialogProps } from './TabTipDialogSection'
import './tab.css'

export type LazyTabTipProps =
  | (TabTipActionProps & { layout?: 'standalone' })
  | (TabTipDialogProps & { layout: 'dialog' })

const load = () =>
  import('./TabTipActionLive').then((m) => ({ default: m.TabTipActionLive }))

const TabTipActionLive = dynamic(load, {
  ssr: false,
  loading: () => <TabSkeleton lines={2} />,
})
// The dialog renders on the client only (it opens on a press), so a plain
// lazy component: its placeholder takes the shape the dialog expects from
// the reader's tab, which a `next/dynamic` loading component cannot (#701).
const TabTipDialogLive = lazy(load)

export function LazyTabTipAction(props: LazyTabTipProps) {
  return props.layout === 'dialog' ? (
    <Suspense
      fallback={
        <TabTipDialogSkeleton
          {...(props.placeholder ?? { shape: 'line' })}
          amountCents={props.amountCents}
        />
      }
    >
      <TabTipDialogLive {...props} />
    </Suspense>
  ) : (
    <TabTipActionLive {...props} />
  )
}
