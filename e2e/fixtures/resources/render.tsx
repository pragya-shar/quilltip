import { renderToString } from 'react-dom/server'
import { FixtureApp } from './App'

/** The server half: a resource page's HTML for a path. */
export function render(_search: string, path: string): { html: string } {
  return { html: renderToString(<FixtureApp path={path} />) }
}
