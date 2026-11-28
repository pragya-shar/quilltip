import Link from 'next/link'

/**
 * What a visitor without scripts sees on Write: it is not public reading,
 * and writing needs them (drafts are saved by the page itself).
 */
export function NeedsScript() {
  return (
    <noscript>
      <p className="qt-write__no-script">
        Write needs JavaScript. Turn it on to write and keep your drafts.{' '}
        <Link href="/">Read on Quilltip</Link> works without it.
      </p>
    </noscript>
  )
}
