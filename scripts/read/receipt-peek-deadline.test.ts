// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useReceiptPeek } from '@/components/read/useReceiptPeek'
import type { ReceiptProps } from '@/components/read/receipt'

vi.mock('@/shell/sheets/loadSheet', () => ({
  preloadSheet: async () => ({ ReceiptShare: () => null }),
}))

it('a cancelled share resumes the original receipt deadline', async () => {
  const receipt: ReceiptProps = {
    requestId: 'request-1',
    amount: { cents: 100, display: '$1.00' },
    article: {
      id: 'article' as ReceiptProps['article']['id'],
      href: '/tomas/ledger',
      title: 'The Ledger',
      writer: {
        id: null,
        name: 'Tomás Reyes',
        firstName: 'Tomás',
        username: 'tomas',
      },
    },
    line: { text: 'A line.', startOffset: 10, endOffset: 17, anchor: null },
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const root = createRoot(document.createElement('div'))
  let dock!: ReturnType<typeof useReceiptPeek>

  function Harness() {
    dock = useReceiptPeek(null, 'reader')
    return null
  }

  try {
    act(() => root.render(createElement(Harness)))
    await act(async () => dock.show(receipt, false))
    act(() => dock.peek!.onShareState('pending'))
    act(() => vi.advanceTimersByTime(5000))
    act(() => dock.peek!.onShareState('released'))
    act(() => vi.advanceTimersByTime(999))
    expect(dock.peek?.receipt).toBe(receipt)
    act(() => vi.advanceTimersByTime(1))
    expect(dock.peek).toBeNull()
  } finally {
    act(() => root.unmount())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
