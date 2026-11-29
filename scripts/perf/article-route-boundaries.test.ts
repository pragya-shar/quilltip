import { existsSync } from 'fs'
import { join } from 'path'
import { fileURLToPath } from 'url'
import { describe, expect, it } from 'vitest'

/**
 * The writer and article routes' not-found boundaries. A not-found file in
 * a segment wraps every route below it, and its client code then loads
 * with each of them: a not-found file in `[username]` would load with every
 * article page. Both routes are the shell's and use its one not-found.
 */

// The legacy pages' root: the writer route left it.
const APP = fileURLToPath(new URL('../../app/(legacy)', import.meta.url))
// The application shell's root, which serves the article route.
const SHELL = fileURLToPath(new URL('../../app/(app)', import.meta.url))
const has = (...segments: string[]) => existsSync(join(APP, ...segments))

/** not-found files on the way from a root down to a segment path. */
function notFoundFilesAbove(root: string, segments: string[]): string[] {
  const found: string[] = []
  for (let depth = 0; depth <= segments.length; depth++) {
    const dir = segments.slice(0, depth)
    for (const name of ['not-found.tsx', 'not-found.ts', 'not-found.jsx'])
      if (existsSync(join(root, ...dir, name)))
        found.push([...dir, name].join('/'))
  }
  return found
}

describe('the article route and the writer not-found screen', () => {
  it('keeps no legacy writer route: the shell serves /{handle}', () => {
    expect(has('[username]')).toBe(false)
    expect(
      existsSync(join(SHELL, '(public)', '[username]', '(writer)', 'page.tsx'))
    ).toBe(true)
  })

  it("gives the writer page its own not-found, in its group, and the article only the shell's", () => {
    // The writer's own title sits in the (writer) group, which wraps the
    // writer page alone: an article route never loads it.
    expect(notFoundFilesAbove(SHELL, ['(public)', '[username]'])).toEqual([
      'not-found.tsx',
    ])
    expect(
      notFoundFilesAbove(SHELL, ['(public)', '[username]', '(writer)'])
    ).toEqual(['not-found.tsx', '(public)/[username]/(writer)/not-found.tsx'])
    expect(
      notFoundFilesAbove(SHELL, ['(public)', '[username]', '[slug]'])
    ).toEqual(['not-found.tsx'])
  })
})
