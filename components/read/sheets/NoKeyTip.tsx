'use client'

import { Choices } from '@/system/components/Choices'
import { CopyLinkChoice } from '@/system/components/CopyLinkChoice'
import { PassageMark } from '@/system/components/PassageMark'
import { Prose } from '@/system/components/Prose'
import type { SheetBodyProps } from '@/shell/sheets/types'
import type { NoKeyTipProps } from '../noKeyTip'

/**
 * For a reader with money in the balance on a browser that cannot hold a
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
  return (
    <Choices
      lead={
        <>
          {/* The title names the writer for a tip on the article; for a
              line, the line leads and the writer follows it. */}
          {props.line ? (
            <>
              <Prose variant="line" className="qt-nokey__line">
                <p>
                  <PassageMark state="chosen">{props.line}</PassageMark>
                </p>
              </Prose>
              <p className="qt-nokey__to">to {props.writerName}</p>
            </>
          ) : null}
        </>
      }
      note="This browser cannot tip from your balance. Your balance stays as it is, and you can tip from it in a normal window of an updated browser."
      dismissLabel="Keep reading"
      onDismiss={close}
    >
      <CopyLinkChoice
        primary
        href={props.href}
        toast={
          props.line
            ? { title: 'Link copied', description: 'It opens on this line.' }
            : {
                title: 'Link copied',
                description: 'It opens on this article.',
              }
        }
      >
        {props.line ? 'Copy link to this line' : 'Copy link to this article'}
      </CopyLinkChoice>
    </Choices>
  )
}
