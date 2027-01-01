import { vi } from 'vitest'
import { OUTBOX_KEY } from '@/lib/payments/storedTips'

/**
 * `localStorage` that refuses one of the writes that put a tip aside
 * (`waiting`), the nth after `refuse`, and takes every other write, also later
 * ones. A spy on `Storage.prototype` is never called here. In place before the
 * page's outbox is made, so once for a file.
 */
export function refusingStorage() {
  const marks = { nth: 0, asked: 0, refused: 0 }
  const real = globalThis.localStorage
  const setItem = (key: string, value: string) => {
    const isMark = key === OUTBOX_KEY && value.includes('"waiting":true')
    if (isMark && ++marks.asked === marks.nth) {
      marks.refused += 1
      throw new DOMException('full', 'QuotaExceededError')
    }
    real.setItem(key, value)
  }
  vi.stubGlobal(
    'localStorage',
    new Proxy(real, {
      get(target, name) {
        if (name === 'setItem') return setItem
        const value = Reflect.get(target, name, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  )
  return {
    marks,
    /** From now on; 0 refuses none. */
    refuse: (nth: number) =>
      void Object.assign(marks, { nth, asked: 0, refused: 0 }),
  }
}
