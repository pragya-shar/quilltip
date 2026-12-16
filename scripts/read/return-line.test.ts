// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearReturnTop,
  saveReturnTop,
  takeReturnTop,
} from '@/components/read/returnLine'
import {
  intentWaitsFor,
  saveIntent,
  tipIntent,
} from '@/components/read/signInIntent'
import { cleanups } from '@/shell/signOut/read'

function chosenLineAt(top: number) {
  document.body.innerHTML =
    '<mark class="qt-mark" data-state="chosen">A line.</mark>'
  const mark = document.querySelector('mark')!
  mark.getBoundingClientRect = () => ({ top }) as DOMRect
}

beforeEach(() => {
  sessionStorage.clear()
  document.body.innerHTML = ''
})

describe('where the chosen line sat as the reader left', () => {
  it('is taken once, for its own page only', () => {
    chosenLineAt(312.4)
    saveReturnTop('/tomas/ledger')
    expect(takeReturnTop('/mara/other')).toBeNull()
    saveReturnTop('/tomas/ledger')
    expect(takeReturnTop('/tomas/ledger')).toBe(312)
    expect(takeReturnTop('/tomas/ledger')).toBeNull()
  })

  it('is nothing with no line chosen, or after 30 minutes', () => {
    saveReturnTop('/tomas/ledger')
    expect(takeReturnTop('/tomas/ledger')).toBeNull()
    chosenLineAt(100)
    saveReturnTop('/tomas/ledger')
    expect(
      takeReturnTop('/tomas/ledger', Date.now() + 31 * 60 * 1000)
    ).toBeNull()
  })

  it('goes on sign-out, with the kept intent', async () => {
    chosenLineAt(100)
    saveReturnTop('/tomas/ledger')
    saveIntent(
      tipIntent({
        path: '/tomas/ledger',
        articleId: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
        passage: { text: 'A line.', startOffset: 10, endOffset: 17 },
        amount: { cents: 100, display: '$1.00', short: '$1' },
        writer: 'Tomás Reyes',
      })!
    )
    expect(intentWaitsFor('/tomas/ledger')).toBe(true)
    for (const cleanup of cleanups) await cleanup.run({ unfinished: [] })
    expect(intentWaitsFor('/tomas/ledger')).toBe(false)
    expect(takeReturnTop('/tomas/ledger')).toBeNull()
    clearReturnTop()
  })
})
