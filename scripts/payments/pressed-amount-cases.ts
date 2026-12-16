/**
 * One table for every early press: the engine's queued taps and the tip
 * bar's hand-off both call `sendablePressedAmount` (lib/payments/views.ts),
 * so a press sends the amount on the button or nothing. A plain module, so
 * importing it runs no tests.
 */
export const PRESSED_AMOUNT_CASES: readonly {
  pressed: number
  offered: readonly number[] | undefined
  sends: number | null
}[] = [
  { pressed: 100, offered: [25, 50, 100, 200, 500], sends: 100 },
  { pressed: 100, offered: [10, 25, 50], sends: null },
  { pressed: 100, offered: [200, 500], sends: null },
  { pressed: 50, offered: [10, 25, 100], sends: null },
  { pressed: 100, offered: [], sends: null },
  { pressed: 500, offered: [100, 500], sends: 500 },
  // Odd input: never a send.
  { pressed: Number.NaN, offered: [Number.NaN], sends: null },
  { pressed: 0, offered: [0, 100], sends: null },
  { pressed: -100, offered: [-100], sends: null },
  {
    pressed: Number.POSITIVE_INFINITY,
    offered: [Number.POSITIVE_INFINITY],
    sends: null,
  },
  { pressed: 100, offered: undefined, sends: null },
]
