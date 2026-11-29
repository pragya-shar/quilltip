import { renderToString } from 'react-dom/server'
import { FixtureApp } from './App'
import { shelfState } from './state'

/** The server half: the Shelf's HTML for a query string. */
export function render(search: string): { html: string } {
  return { html: renderToString(<FixtureApp state={shelfState(search)} />) }
}
