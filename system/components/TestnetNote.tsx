import { cx } from '../cx'

/** The testnet line, long form. It carries this phrase and no other. */
export const TESTNET_NOTE =
  'Quilltip runs on Stellar testnet. Tips have no cash value.'

/** The testnet line, short form: where room is tight (a dock, a receipt's
 * foot). The same claim in fewer words. */
export const TESTNET_NOTE_SHORT = 'Stellar testnet. No cash value.'

/**
 * The testnet line: once on every screen that shows a tip or balance amount
 * in dollars, and never on a screen with no money figure. Never twice on
 * one screen. `short` draws the short form. At 12 px, quiet, under the
 * figures.
 */
export function TestnetNote({
  className,
  short = false,
}: {
  className?: string
  short?: boolean
}) {
  return (
    <p
      className={cx('qt-testnet', className)}
      data-form={short ? 'short' : undefined}
    >
      {short ? TESTNET_NOTE_SHORT : TESTNET_NOTE}
    </p>
  )
}
