import { describe, expect, it } from 'vitest'
import { sendablePressedAmount } from '../../lib/payments/views'

import { PRESSED_AMOUNT_CASES } from './pressed-amount-cases'

describe('the amount an early press may send', () => {
  it.each(PRESSED_AMOUNT_CASES)(
    'pressed $pressed with $offered offered sends $sends',
    ({ pressed, offered, sends }) => {
      expect(sendablePressedAmount(pressed, offered)).toBe(sends)
    }
  )
})
