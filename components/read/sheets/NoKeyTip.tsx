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
      note={
        props.funded
          ? 'This browser cannot tip from your balance. Your balance stays as it is, and you can tip from it in a normal window of an updated browser.'
          : 'This browser cannot tip from a balance. In a normal window of an updated browser you can add money and tip.'
      }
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
