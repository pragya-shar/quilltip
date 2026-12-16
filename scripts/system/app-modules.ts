import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * Every module a page under app/(app) can load, through static and lazy
 * imports: the pages, the shell, the system, the surfaces and their lazily
 * loaded sheets. For the rules that hold for the whole new app
 * (scripts/system/*.test.ts). Paths are relative to the repository.
 */

export const ROOT = path.resolve(__dirname, '../..')

const SOURCE = /\.(tsx?|mjs|js)$/
const IMPORT =
  /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return files(full)
    return SOURCE.test(name) ? [full] : []
  })
}

function resolve(spec: string, from: string): string | null {
  let base: string
  if (spec.startsWith('@/')) base = path.join(ROOT, spec.slice(2))
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec)
  else return null
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mjs`,
    `${base}.js`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  return null
}

/** The new app's modules (repository paths), each with its source. */
export function appModules(): Map<string, string> {
  const out = new Map<string, string>()
  const queue = files(path.join(ROOT, 'app', '(app)'))
  while (queue.length > 0) {
    const file = queue.pop()!
    const rel = path.relative(ROOT, file)
    if (out.has(rel)) continue
    const source = readFileSync(file, 'utf8')
    out.set(rel, source)
    for (const match of source.matchAll(IMPORT)) {
      const next = resolve((match[1] ?? match[2] ?? match[3])!, file)
      if (next) queue.push(next)
    }
  }
  return out
}

/** Source without its comments, line numbers kept. A `//` inside a string
 * ("https://…") is left alone. */
export function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}
