/**
 * Reads `convex/` sources for guard tests. Comments are blanked, so a word in
 * a comment is not a reference; strings, template strings and regular
 * expressions stay as written. Each match is named by the top-level
 * declaration that holds it (an `export const` Convex function, a helper
 * `function` or `const`, or `(module)` for an import or re-export), and a
 * holder that is not public is followed to everything that names it, until
 * only public holders remain.
 */

/** Source text by path relative to `convex/`, without `_generated`. */
export type Sources = Record<string, string>

export type Holder = { name: string; kind: string; exported: boolean }

export type Reach = {
  file: string
  holder: string
  kind: string
  /** The text that named the reference, or the helper it reached. */
  via: string
}

const PUBLIC_KINDS = new Set([
  'query',
  'mutation',
  'action',
  'httpAction',
  'default',
  '(module)',
])

export function isPublicKind(kind: string): boolean {
  return PUBLIC_KINDS.has(kind)
}

/** `import.meta.glob` results keyed by their path relative to `convex/`. */
export function convexFiles(glob: Record<string, string>): Sources {
  const files: Sources = {}
  for (const [path, source] of Object.entries(glob)) {
    const file = path.replace(/^.*?\/convex\//, '')
    if (file.startsWith('_generated/')) continue
    files[file] = source
  }
  return files
}

/** Whether a `/` at `i` starts a regular expression, not a division. */
function startsRegex(code: string, i: number): boolean {
  let j = i - 1
  while (j >= 0 && /\s/.test(code[j]!)) j -= 1
  if (j < 0) return true
  if ('(,=:[!&|?{};+-*%<>~^'.includes(code[j]!)) return true
  return /\b(?:return|typeof|case|in|of|void|yield|await)$/.test(
    code.slice(Math.max(0, j - 6), j + 1)
  )
}

/** `source` with every comment replaced by spaces (line breaks kept). */
export function withoutComments(source: string): string {
  const out = source.split('')
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k += 1) if (out[k] !== '\n') out[k] = ' '
  }
  // Each entry: brace depth inside a `${ }` of a template string.
  const templates: number[] = []
  let i = 0
  const n = source.length
  const skipQuoted = (quote: string) => {
    i += 1
    while (i < n && source[i] !== quote) {
      if (source[i] === '\\') i += 1
      i += 1
    }
    i += 1
  }
  const skipTemplate = () => {
    // From just after a backtick or a closing `}` of `${ }`.
    while (i < n) {
      if (source[i] === '\\') i += 2
      else if (source[i] === '`') {
        i += 1
        return
      } else if (source[i] === '$' && source[i + 1] === '{') {
        templates.push(0)
        i += 2
        return
      } else i += 1
    }
  }
  while (i < n) {
    const c = source[i]!
    const next = source[i + 1]
    if (c === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      const stop = end === -1 ? n : end
      blank(i, stop)
      i = stop
    } else if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end === -1 ? n : end + 2
      blank(i, stop)
      i = stop
    } else if (c === "'" || c === '"') {
      skipQuoted(c)
    } else if (c === '`') {
      i += 1
      skipTemplate()
    } else if (c === '/' && startsRegex(source, i)) {
      i += 1
      let inClass = false
      while (i < n && (inClass || source[i] !== '/') && source[i] !== '\n') {
        if (source[i] === '\\') i += 1
        else if (source[i] === '[') inClass = true
        else if (source[i] === ']') inClass = false
        i += 1
      }
      i += 1
    } else if (c === '{' && templates.length) {
      templates[templates.length - 1]! += 1
      i += 1
    } else if (c === '}' && templates.length) {
      if (templates[templates.length - 1] === 0) {
        templates.pop()
        i += 1
        skipTemplate()
      } else {
        templates[templates.length - 1]! -= 1
        i += 1
      }
    } else i += 1
  }
  return out.join('')
}

type Declared = Holder & { at: number; nameAt: number }

/** The top-level declarations of `code` (comments already blanked). */
function declarations(code: string): Declared[] {
  const found: Declared[] = []
  for (const m of code.matchAll(
    /^(export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/gm
  )) {
    found.push({
      name: m[2]!,
      kind: 'function',
      exported: !!m[1],
      at: m.index,
      nameAt: m.index + m[0].length - m[2]!.length,
    })
  }
  for (const m of code.matchAll(
    /^(export\s+)?(?:const|let|var)\s+(\w+)\b[^=\n]*=\s*(?:(\w+)\s*[(<])?/gm
  )) {
    found.push({
      name: m[2]!,
      kind: m[3] ?? 'const',
      exported: !!m[1],
      at: m.index,
      nameAt: m.index + m[0].indexOf(m[2]!, (m[1] ?? '').length),
    })
  }
  for (const m of code.matchAll(
    /^export\s+default\b(?!\s+(?:async\s+)?function)/gm
  )) {
    found.push({
      name: 'default',
      kind: 'default',
      exported: true,
      at: m.index,
      nameAt: -1,
    })
  }
  return found.sort((a, b) => a.at - b.at)
}

const MODULE: Declared = {
  name: '(module)',
  kind: '(module)',
  exported: false,
  at: -1,
  nameAt: -1,
}

/** The declaration that holds `index`; imports and re-exports are the module's. */
function holderAt(code: string, decls: Declared[], index: number): Declared {
  const lineStart = code.lastIndexOf('\n', index - 1) + 1
  const statement = code.slice(lineStart, index)
  const inImport =
    /^\s*(?:import|export\s*(?:\*|\{))/.test(statement) ||
    /^\s*\}\s*from\s/.test(code.slice(lineStart))
  if (inImport) return MODULE
  return decls.filter((d) => d.at <= index).at(-1) ?? MODULE
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

/** Places in comment-blanked code, each with the text that names it. */
export type Finder = (code: string) => { index: number; via: string }[]

/** A finder for every match of `pattern`. */
export function matches(pattern: RegExp): Finder {
  return (code) =>
    [...code.matchAll(new RegExp(pattern.source, 'g'))].map((m) => ({
      index: m.index,
      via: m[0],
    }))
}

/**
 * Every `db.insert`, `db.patch` or `db.replace` whose arguments set
 * `published` to anything but the literal `false`.
 */
export const publishedWrites: Finder = (code) => {
  const found: { index: number; via: string }[] = []
  for (const call of code.matchAll(
    /\bdb\s*\.\s*(?:insert|patch|replace)\s*\(/g
  )) {
    let depth = 0
    let end = call.index + call[0].length - 1
    for (; end < code.length; end += 1) {
      if (code[end] === '(') depth += 1
      else if (code[end] === ')' && --depth === 0) break
    }
    const args = code.slice(call.index, end + 1)
    for (const m of args.matchAll(
      /\bpublished\b\s*(?::\s*([^,\n}]+?)\s*(?=[,\n}])|(?=\s*[,}]))/g
    )) {
      const value = m[1]?.trim() ?? '(shorthand)'
      if (value !== 'false')
        found.push({ index: call.index + m.index, via: `published: ${value}` })
    }
  }
  return found
}

/**
 * Every place in `sources` that `seed` finds, and every place that names a
 * non-public holder of one, followed until only public holders remain.
 */
export function reach(sources: Sources, seed: RegExp | Finder): Reach[] {
  const find = seed instanceof RegExp ? matches(seed) : seed
  const code: Sources = {}
  const decls: Record<string, Declared[]> = {}
  for (const [file, source] of Object.entries(sources)) {
    code[file] = withoutComments(source)
    decls[file] = declarations(code[file]!)
  }
  const found: Reach[] = []
  const seen = new Set<string>()
  const queued = new Set<string>()
  const queue: { file: string; holder: Declared }[] = []
  const add = (file: string, index: number, via: string) => {
    // One entry per place, however many ways reach it.
    if (seen.has(`${file}@${index}`)) return
    seen.add(`${file}@${index}`)
    const holder = holderAt(code[file]!, decls[file]!, index)
    found.push({ file, holder: holder.name, kind: holder.kind, via })
    const key = `${file} ${holder.name}`
    if (!isPublicKind(holder.kind) && !queued.has(key)) {
      queued.add(key)
      queue.push({ file, holder })
    }
  }
  for (const file of Object.keys(code)) {
    for (const { index, via } of find(code[file]!)) add(file, index, via)
  }
  while (queue.length) {
    const { file, holder } = queue.shift()!
    const modulePath = file.replace(/\.ts$/, '')
    const name = escape(holder.name)
    const targets: { file: string; pattern: RegExp }[] = []
    if (holder.kind.startsWith('internal')) {
      const dotted = modulePath.split('/').map(escape).join('\\.')
      const pattern = new RegExp(
        `\\b(?:internal|api)\\.${dotted}\\.${name}\\b|['"\`]${escape(modulePath)}:${name}['"\`]`,
        'g'
      )
      for (const other of Object.keys(code))
        targets.push({ file: other, pattern })
    } else {
      targets.push({ file, pattern: new RegExp(`\\b${name}\\b`, 'g') })
      if (holder.exported) {
        const base = escape(modulePath.split('/').at(-1)!)
        const imports = new RegExp(`from\\s+['"][./\\w-]*\\b${base}['"]`)
        for (const other of Object.keys(code)) {
          if (other !== file && imports.test(code[other]!))
            targets.push({
              file: other,
              pattern: new RegExp(`\\b${name}\\b`, 'g'),
            })
        }
      }
    }
    for (const target of targets) {
      for (const m of code[target.file]!.matchAll(target.pattern)) {
        // Its own name where it is declared, or a call to itself.
        if (target.file === file) {
          if (m.index === holder.nameAt) continue
          const at = holderAt(code[file]!, decls[file]!, m.index)
          if (at.name === holder.name) continue
        }
        add(target.file, m.index, m[0])
      }
    }
  }
  return found.sort((a, b) =>
    `${a.file} ${a.holder} ${a.via}`.localeCompare(
      `${b.file} ${b.holder} ${b.via}`
    )
  )
}

/** The public holders `reach` found, as `file holder`, sorted. */
export function publicHolders(found: Reach[]): string[] {
  return [
    ...new Set(
      found
        .filter((r) => isPublicKind(r.kind))
        .map((r) => `${r.file} ${r.holder}`)
    ),
  ].sort()
}
