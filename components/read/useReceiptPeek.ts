import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { preloadSheet } from '@/shell/sheets/loadSheet'
import { rescueFocus } from '@/system/focusRescue'
import type { ChosenLine } from './LineEngine'
import { RECEIPT_SHEET, type ReceiptProps } from './receipt'
import type { loadReceipt } from './receiptLoader'
import type { ShareState } from './sheets/ReceiptShare'

const PEEK_MS = 6000
const RECEIPT_WARMUP_MS = 250

type ReceiptModule = Awaited<ReturnType<typeof loadReceipt>>
type Share = ReceiptModule['ReceiptShare']
let loadedShare: Share | undefined

export function warmReceipt() {
  return (preloadSheet(RECEIPT_SHEET, true) as Promise<ReceiptModule>).then(
    (module) => (loadedShare = module.ReceiptShare),
    () => null
  )
}

export function useReceiptPeek(
  passage: ChosenLine | null,
  session: string | null
) {
  const row = useRef<HTMLDivElement>(null)
  const active = useRef<{
    session: string | null
    line: ReceiptProps['line']
    dispose: () => void
  }>(null)
  const [peek, setPeek] = useState<{
    receipt: ReceiptProps
    Share: Share | null
    signal: AbortSignal
    onShareState: (state: ShareState) => void
  } | null>(null)

  const close = useCallback(() => {
    if (!active.current) return
    active.current.dispose()
    active.current = null
    rescueFocus(row.current)
    setPeek(null)
  }, [])

  function show(receipt: ReceiptProps, stays: boolean) {
    close()
    const { line } = receipt
    const controller = new AbortController()
    const { signal } = controller
    const ends = Date.now() + PEEK_MS
    let expiry: ReturnType<typeof setTimeout> | undefined
    let warmup: ReturnType<typeof setTimeout> | undefined
    active.current = {
      session,
      line,
      dispose() {
        controller.abort()
        clearTimeout(expiry)
        clearTimeout(warmup)
      },
    }
    if (line || stays)
      document.addEventListener(
        'pointerdown',
        (event) => {
          if (!row.current?.contains(event.target as Node)) close()
        },
        { capture: true, signal }
      )

    const resume = () => {
      if (stays) return
      const remaining = ends - Date.now()
      if (remaining <= 0) close()
      else expiry = setTimeout(close, remaining)
    }
    const onShareState = (state: ShareState) => {
      clearTimeout(expiry)
      if (state === 'shared') close()
      if (state === 'released') resume()
    }
    resume()

    // Decide once per tip. A late chunk cannot change an offer on screen.
    let decided = false
    const showRow = (Share: Share | null) => {
      if (signal.aborted || decided) return
      decided = true
      clearTimeout(warmup)
      setPeek({ receipt, Share, signal, onShareState })
    }
    const code = warmReceipt()
    if (!line || loadedShare) showRow(line ? loadedShare! : null)
    else {
      warmup = setTimeout(showRow, RECEIPT_WARMUP_MS, null)
      void code.then(showRow)
    }
  }

  useEffect(() => {
    if (passage) void warmReceipt()
  }, [passage])
  useLayoutEffect(() => {
    const offer = active.current
    if (!offer) return
    if (
      offer.session !== session ||
      (passage &&
        (passage.startOffset !== offer.line?.startOffset ||
          passage.endOffset !== offer.line?.endOffset))
    )
      close()
  }, [close, passage, session])
  useLayoutEffect(() => close, [close])

  return { peek, row, show, close }
}
