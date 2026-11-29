import type { ReactNode } from 'react'
import { TAB_ACTIONS, TAB_TIP_DIALOG } from '@/lib/copy/tab'
import { Unseen } from './Unseen'

/**
 * The "no tab" line's words, for the loaded line and its placeholder alike:
 * one source of copy and markup, so the placeholder wraps exactly as the
 * line does at every width and font (#701). With `link`, the loaded line;
 * without it, the same words unseen.
 */
export function NoTabLineWords({
  link,
}: {
  link?: (label: string) => ReactNode
}) {
  if (link) {
    return (
      <>
        {TAB_TIP_DIALOG.noTab} {link(TAB_ACTIONS.open)}
      </>
    )
  }
  return (
    <>
      <Unseen>{TAB_TIP_DIALOG.noTab}</Unseen>{' '}
      <span className="tip-tab-link">
        <Unseen>{TAB_ACTIONS.open}</Unseen>
      </span>
    </>
  )
}
