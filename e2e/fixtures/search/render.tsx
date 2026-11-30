import { renderToString } from 'react-dom/server'
import { FixtureApp } from './App'

/** The server half: the search page's HTML for a query string. */
export function render(search: string): { html: string } {
  return { html: renderToString(<FixtureApp search={search} />) }
}
