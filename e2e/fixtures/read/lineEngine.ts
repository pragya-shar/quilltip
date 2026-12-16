import { lazy } from 'react'
import { LineEngine as ReadyLineEngine } from '../../../components/read/LineEngine'

declare global {
  interface Window {
    mountReadFixtureLines?: () => void
  }
}

// Hold only the returning visit. Its text remains readable while the test
// scrolls, just as it does while the real line controls are downloading.
// `hold-lines`: hold every visit (a shared line's page whose engine is
// slow to arrive).
const query = new URLSearchParams(location.search)
const hold =
  query.has('hold-lines') ||
  (query.has('hold-return-lines') &&
    sessionStorage.getItem('quilltip:return-line') !== null)

export const LineEngine = hold
  ? lazy(async () => {
      await new Promise<void>((resolve) => {
        window.mountReadFixtureLines = resolve
      })
      return { default: ReadyLineEngine }
    })
  : ReadyLineEngine
