import { cx } from '../cx'

/** The one testnet line. It carries this phrase and no other. */
export const TESTNET_NOTE =
  'Quilltip runs on Stellar testnet. Tips are practice money.'

/**
 * The testnet line: once on every screen that shows money, and at the foot
 * of Today, which names tipping. Never twice on one screen.
 * At 12 px, under the figures.
 */
export function TestnetNote({ className }: { className?: string }) {
  return <p className={cx('qt-testnet', className)}>{TESTNET_NOTE}</p>
}
