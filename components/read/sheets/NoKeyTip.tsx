'use client'

import { Choices } from '@/system/components/Choices'
import { CopyLinkChoice } from '@/system/components/CopyLinkChoice'
import { PassageMark } from '@/system/components/PassageMark'
import { Prose } from '@/system/components/Prose'
import type { SheetBodyProps } from '@/shell/sheets/types'
import type { NoKeyTipProps } from '../noKeyTip'
import { lineAddress } from './lineAddress'

/**
 * For a signed-in reader with a balance on a browser that cannot hold a
 * protected quick-tip key: no tip can go from the balance here. The sheet
 * says so without alarm, offers the line's own address for a browser that
 * can, and Keep reading. It never opens a wallet by itself and never says
 * the balance is lost or locked. (A wallet route joins it when the bar has
 * a per-tip wallet path.) A lazily loaded sheet body.
 */
/** What the sheet says: by cause when it is known, and whether the
 * balance covers this tip. */
export function noteOf(cause: NoKeyTipProps['cause'], funded: boolean): string {
  // A store that does not open: the one thing the reader can try.
  if (cause === 'no-storage')
    return funded
      ? 'This browser cannot save what tipping needs on this device. Your balance stays as it is. Allowing site data for Quilltip, or another browser, may fix this.'
      : 'This browser cannot save what tipping needs on this device. Allowing site data for Quilltip, or another browser, may fix this.'
  // No Web Locks, an engine that cannot make the key, or no known cause.
  return funded
    ? 'This browser cannot tip from your balance. Your balance stays as it is, and an updated browser can tip from it.'
    : 'This browser cannot tip from a balance. In an updated browser you can add money and tip.'
}

export default function NoKeyTip({
  props,
  close,
}: SheetBodyProps<NoKeyTipProps>) {
  // "This line" only when the link opens on it.
  const onLine = props.line !== null && props.anchor !== null
  return (
    <Choices
      lead={
        props.line ? (
          <>
            <Prose variant="line" className="qt-nokey__line">
              <p>
                <PassageMark state="chosen">{props.line}</PassageMark>
              </p>
            </Prose>
            <p className="qt-nokey__to">to {props.writerName}</p>
          </>
        ) : null
      }
      note={noteOf(props.cause, props.funded)}
      dismissLabel="Keep reading"
      onDismiss={close}
    >
      <CopyLinkChoice
        primary
        href={lineAddress(
          window.location.origin,
          props.articleHref,
          onLine ? props.anchor : null
        )}
        toast={{
          title: 'Link copied',
          description: onLine
            ? 'It opens on this line.'
            : 'It opens on this article.',
        }}
      >
        {onLine ? 'Copy link to this line' : 'Copy link to this article'}
      </CopyLinkChoice>
    </Choices>
  )
}
