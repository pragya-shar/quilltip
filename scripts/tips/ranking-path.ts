/**
 * The functions on the browse ranking's path (#818, #923), found from the
 * code: every top-level declaration in `convex/` that reaches
 * `readRankingTallies`, and every declaration those reach in turn, across
 * relative imports. A test checks that none of them reads stored earnings,
 * whatever a helper is called.
 *
 * The walk is on names, not types: a name that matches a top-level
 * declaration of the same file, or a relative import, counts as reached.
 * That reaches more than the calls themselves, never less.
 */
import fs from 'fs'
import path from 'path'
import ts from 'typescript'

export type Sources = ReadonlyMap<string, string>

type Declaration = { file: string; name: string; node: ts.Node; text: string }
type Module = {
  declarations: Map<string, Declaration>
  imports: Map<string, { file: string; name: string }>
}

const ROOT_NAME = 'readRankingTallies'

/** The `.ts` files of `convex/`, keyed by their path from the repository. */
export function readConvexSources(repo: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(repo, dir), {
      withFileTypes: true,
    })) {
      const rel = path.posix.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== '_generated' && entry.name !== 'node_modules')
          walk(rel)
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        out.set(rel, fs.readFileSync(path.join(repo, rel), 'utf8'))
      }
    }
  }
  walk('convex')
  return out
}

function resolve(
  sources: Sources,
  from: string,
  spec: string
): string | undefined {
  if (!spec.startsWith('.')) return undefined
  const base = path.posix.join(path.posix.dirname(from), spec)
  return [`${base}.ts`, `${base}/index.ts`].find((f) => sources.has(f))
}

function parse(sources: Sources, file: string): Module {
  const source = ts.createSourceFile(
    file,
    sources.get(file)!,
    ts.ScriptTarget.Latest,
    true
  )
  const declarations = new Map<string, Declaration>()
  const imports = new Map<string, { file: string; name: string }>()
  const add = (name: string, node: ts.Node) =>
    declarations.set(name, { file, name, node, text: node.getText(source) })
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      add(statement.name.text, statement)
    } else if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) add(d.name.text, d)
      }
    } else if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const target = resolve(sources, file, statement.moduleSpecifier.text)
      const bindings = statement.importClause?.namedBindings
      if (target && bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          imports.set(el.name.text, {
            file: target,
            name: (el.propertyName ?? el.name).text,
          })
        }
      }
    }
  }
  return { declarations, imports }
}

function namesIn(node: ts.Node): Set<string> {
  const names = new Set<string>()
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n)) names.add(n.text)
    ts.forEachChild(n, visit)
  }
  ts.forEachChild(node, visit)
  return names
}

/** Every declaration on the ranking path, keyed `file#name`. */
export function rankingPath(sources: Sources): Map<string, Declaration> {
  const modules = new Map<string, Module>()
  const moduleOf = (file: string) => {
    let m = modules.get(file)
    if (!m) modules.set(file, (m = parse(sources, file)))
    return m
  }
  const key = (d: { file: string; name: string }) => `${d.file}#${d.name}`
  const edges = new Map<string, Declaration[]>()
  const next = (d: Declaration): Declaration[] => {
    const cached = edges.get(key(d))
    if (cached) return cached
    const m = moduleOf(d.file)
    const out: Declaration[] = []
    for (const name of namesIn(d.node)) {
      if (name === d.name) continue
      const local = m.declarations.get(name)
      if (local) out.push(local)
      const imported = m.imports.get(name)
      if (imported) {
        const target = moduleOf(imported.file).declarations.get(imported.name)
        if (target) out.push(target)
      }
    }
    edges.set(key(d), out)
    return out
  }
  const closure = (start: Declaration) => {
    const seen = new Map<string, Declaration>([[key(start), start]])
    const stack = [start]
    while (stack.length) {
      for (const n of next(stack.pop()!)) {
        if (seen.has(key(n))) continue
        seen.set(key(n), n)
        stack.push(n)
      }
    }
    return seen
  }
  const path_ = new Map<string, Declaration>()
  for (const file of sources.keys()) {
    for (const d of moduleOf(file).declarations.values()) {
      const reach = closure(d)
      if (![...reach.values()].some((r) => r.name === ROOT_NAME)) continue
      for (const [k, r] of reach) path_.set(k, r)
    }
  }
  return path_
}

/** Names that read or carry stored earnings or stored tip figures. */
export const EARNINGS_READ =
  /'authorEarnings'|totalEarned|earned(Cents|BaseUnits)|[Ee]arningsRow|\.tipCount\b|\.totalTipsUsd\b/

/** The one earnings declaration the path may reach: a pure rounding helper. */
export const ALLOWED_EARNINGS_CODE = ['convex/lib/authorEarnings.ts#roundCents']

/** Declarations on the path that read stored earnings, as `file#name`. */
export function earningsReadsOnPath(sources: Sources): string[] {
  const found: string[] = []
  for (const [k, d] of rankingPath(sources)) {
    if (ALLOWED_EARNINGS_CODE.includes(k)) continue
    if (
      /[Ee]arnings/.test(path.posix.basename(d.file)) ||
      EARNINGS_READ.test(d.text)
    )
      found.push(k)
  }
  return found.sort()
}
