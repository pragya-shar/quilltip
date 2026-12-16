import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The new app's toasts are the system's (system/toast.ts, one ToastRegion in
// the shell). sonner's Toaster is mounted only by the legacy layout
// (components/providers/Providers.tsx), so a sonner toast raised on a shell
// page would never show. This walks every module a page under app/(app)
// can load, static or lazy, and refuses sonner anywhere in it, including
// through a shared hook or a lazily loaded sheet.

const root = path.resolve(__dirname, '../..')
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
  if (spec.startsWith('@/')) base = path.join(root, spec.slice(2))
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

/** Each module reached from `starts`, with the module that reached it. */
function reach(starts: readonly string[]) {
  const from = new Map<string, string | null>()
  const packages: { pkg: string; file: string }[] = []
  const queue: [string, string | null][] = starts.map((file) => [file, null])
  for (let i = 0; i < queue.length; i++) {
    const [file, parent] = queue[i]!
    if (from.has(file)) continue
    from.set(file, parent)
    for (const match of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      const spec = (match[1] ?? match[2] ?? match[3])!
      const next = resolve(spec, file)
      if (next) queue.push([next, file])
      else if (!spec.startsWith('.') && !spec.startsWith('@/'))
        packages.push({ pkg: spec, file })
    }
  }
  return { from, packages }
}

function chain(from: Map<string, string | null>, file: string): string {
  const out: string[] = []
  for (let at: string | null = file; at; at = from.get(at) ?? null)
    out.push(path.relative(root, at))
  return out.join(' <- ')
}

describe('toasts in the new app', () => {
  const pages = files(path.join(root, 'app', '(app)'))
  const { from, packages } = reach(pages)

  it('walks the shell, the system and the surfaces', () => {
    const reached = [...from.keys()].map((f) => path.relative(root, f))
    expect(reached).toContain('shell/AppShell.tsx')
    expect(reached).toContain('system/components/ToastRegion.tsx')
    // Parts and sheet bodies loaded later count too.
    expect(reached).toContain('components/read/DockReceipt.tsx')
    expect(reached).toContain('components/read/sheets/ShareLine.tsx')
  })

  it('never reach sonner, whose toaster only the legacy layout mounts', () => {
    const found = packages
      .filter(({ pkg }) => pkg === 'sonner' || pkg.startsWith('sonner/'))
      .map(({ file }) => chain(from, file))
    expect(
      found,
      "use showToast from '@/system/toast'; sonner's toaster is not on shell pages"
    ).toEqual([])
  })
})
