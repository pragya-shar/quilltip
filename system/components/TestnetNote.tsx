import { cx } from '../cx'

/** The one testnet line. It carries this phrase and no other. */
export const TESTNET_NOTE =
  'Quilltip runs on Stellar testnet. Tips are practice money.'

/**
 * The testnet line, in four places only: the foot of Today, the foot of
 * Balance, as fine print in the one sheet where money first comes in, and
 * the empty writer desk.
 * At 12 px, under the figures.
 */
export function TestnetNote({ className }: { className?: string }) {
  return <p className={cx('qt-testnet', className)}>{TESTNET_NOTE}</p>
}
