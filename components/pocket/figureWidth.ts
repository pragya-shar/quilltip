import type { CSSProperties } from 'react'
import { figureState, type MoneyValue } from '@/system/money/figure'

/**
 * How wide a large amount can be, in its own font size, so that its style can
 * hold it on one line (pocket.css, addMoney.css). An amount is set in Literata.
 * A page view with no Literata and no fallback for it draws the system's own
 * serif, up to a fifth wider, and "$0.24375" or "119.9484795 XLM" then ran past
 * its box or broke in two.
 *
 * The widths are the widest of DejaVu Serif and Verdana, in bold: a digit or
 * "$", and a point or comma.
 */
const DIGIT = 0.712
const POINT = 0.362
/** "≈" in the interface's font at its own size, with its margin. */
const ABOUT = 0.6
const SIGN = 0.93
/** `--qt-money-cents-size`, and the margin before the cents (money.css). */
export const CENTS_SIZE = 0.5
const CENTS_MARGIN = 0.05
/** `--qt-track-money`, on every letter but those of small cents. */
export const TRACK = -0.035

const width = (text: string) =>
  [...text].reduce(
    (em, letter) => em + (letter === '.' || letter === ',' ? POINT : DIGIT),
    0
  )

/** The width of a dollar amount as MoneyFigure draws it. Null: no amount. */
export function moneyWidth(value: MoneyValue | null): number | null {
  const state = figureState(value)
  if (state.kind !== 'value') return null
  const { approx, sign, whole, fraction } = state.parts
  // Under a dollar the cents are drawn at the full size.
  const small = whole === '0' ? '' : fraction
  const large = `$${whole}${small ? '' : fraction}`
  return (
    (approx ? ABOUT : 0) +
    (sign ? SIGN : 0) +
    width(large) +
    large.length * TRACK +
    (small ? CENTS_MARGIN + CENTS_SIZE * width(small) : 0)
  )
}

/** The width of a token amount's number: "119.9484795" of "119.9484795 XLM".
 * The token's name may take a line of its own. */
export const tokenWidth = (text: string): number => width(text.split(' ')[0]!)

/** Hands the width to the style of a large amount. */
export const figureWidthStyle = (em: number | null) =>
  em === null
    ? undefined
    : ({ '--qt-figure-em': Number(em.toFixed(3)) } as CSSProperties)
