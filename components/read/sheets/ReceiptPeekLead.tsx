'use client'

import { Icon } from '@/system/components/Icon'
import { DoneIcon } from '@/system/icons'
import { firstName } from '@/system/money/tip'
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import type { paymentsStore } from '@/lib/payments/store'
import type { ReceiptProps } from '../receipt'
import type { ChosenLine } from '../LineEngine'
import { ReceiptShare, type ShareState } from './ReceiptShare'

export type ReceiptPeek = ReceiptProps & {
  session: ReturnType<typeof paymentsStore.get>['session']
  expiresAt: number
  selected: ChosenLine | null
  held?: boolean
}

// Offsets identify the same chosen line even when the engine redraws it.
const lineKey = (line: ReceiptProps['line']) =>
  line ? `${line.startOffset}:${line.endOffset}` : null

export function ReceiptPeekLead({
  tip,
  passage,
  setPeek,
}: {
  tip: ReceiptPeek
  passage: ChosenLine | null
  setPeek: Dispatch<SetStateAction<ReceiptPeek | null>>
}) {
  const first = useRef(tip)
  const selection = useRef(lineKey(tip.selected))
  useEffect(() => {
    const currentLine = lineKey(passage)
    const changed = currentLine && currentLine !== selection.current
    selection.current = currentLine
    if (changed && currentLine !== lineKey(tip.line))
      setPeek((current) => (current === tip ? null : current))
  }, [passage, setPeek, tip])
  useEffect(() => {
    if (tip.held) return
    const close = () => setPeek((current) => (current === tip ? null : current))
    if (tip.expiresAt !== Infinity) {
      // The dock owns the first deadline. Only a cancelled share can resume it.
      if (first.current === tip) return
      const timer = setTimeout(close, tip.expiresAt - Date.now())
      return () => clearTimeout(timer)
    }
    const onTap = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest('.qt-read__peek')) close()
    }
    document.addEventListener('pointerdown', onTap, true)
    return () => document.removeEventListener('pointerdown', onTap, true)
  }, [setPeek, tip])
  const onShareState = (state: ShareState) => {
    if (state === 'shared' || state === 'dismissed') setPeek(null)
    else
      setPeek((current) => current && { ...current, held: state === 'pending' })
  }
  if (tip.line)
    return (
      <ReceiptShare
        {...tip}
        peek={{ expiresAt: tip.expiresAt, onShareState }}
      />
    )
  const name = tip.article.writer.name
  return (
    <>
      <span className="qt-read__peek-tick" aria-hidden="true">
        <Icon icon={DoneIcon} size={16} />
      </span>
      <span className="qt-read__peek-words">{`You tipped ${firstName(name) || name}`}</span>
    </>
  )
}
