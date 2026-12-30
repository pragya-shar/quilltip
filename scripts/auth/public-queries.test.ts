import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '_generated' || entry.name === 'node_modules') continue
      out.push(...walk(full))
    } else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
      out.push(full.replaceAll('\\', '/'))
    }
  }
  return out
}

const AUTH_IDENTIFIERS = new Set([
  'getAuthUserId',
  'getAuthSessionId',
  'liveIdentity',
  'callerSignedIn',
  'requireOps',
  'requireAdmin',
  'requireAuth',
  'requireUser',
  'getUserIdentity',
])

function convexQueryReadsAuth(apiPath: string): string[] {
  const parts = apiPath.split('.')
  const fnName = parts.pop()!
  const filePath = `convex/${parts.join('/')}.ts`
  const source = readFileSync(filePath, 'utf8')
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true)
  let declNode: ts.Node | null = null
  const localFns = new Map<string, ts.Node>()

  ts.forEachChild(sf, (stmt) => {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      localFns.set(stmt.name.text, stmt)
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          if (decl.name.text === fnName) declNode = decl
          localFns.set(decl.name.text, decl)
        }
      }
    }
  })

  if (!declNode) return [`${filePath}: missing export ${fnName}`]
  const issues: string[] = []
  const visited = new Set<string>()

  function scan(node: ts.Node) {
    if (ts.isIdentifier(node)) {
      if (AUTH_IDENTIFIERS.has(node.text)) {
        issues.push(`${filePath}:${fnName} references ${node.text}`)
      } else if (
        localFns.has(node.text) &&
        !visited.has(node.text) &&
        node.text !== fnName
      ) {
        visited.add(node.text)
        scan(localFns.get(node.text)!)
      }
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'auth' &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'ctx'
    ) {
      issues.push(`${filePath}:${fnName} accesses ctx.auth`)
    }
    ts.forEachChild(node, scan)
  }

  scan(declNode)
  return issues
}

it('only marks genuinely caller-independent Convex queries as public', () => {
  const files = ['lib', 'components', 'hooks', 'shell', 'app'].flatMap(walk)
  const checked: string[] = []
  const violations: string[] = []

  for (const file of files) {
    if (
      file === 'lib/convex/useQueryState.ts' ||
      file === 'lib/convex/useSteadyQuery.ts'
    )
      continue
    const source = readFileSync(file, 'utf8')
    if (
      !source.includes('usePublicQuery') &&
      !source.includes('callerIndependent')
    )
      continue
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf)
        const isPublicHook = callee === 'usePublicQuery'
        const hasCallerIndependent =
          ['useQueryState', 'useSteadyQuery', 'useSteadyState'].includes(
            callee
          ) &&
          node.arguments.length >= 3 &&
          node.arguments[2]!.getText(sf).includes('callerIndependent: true')
        if (isPublicHook || hasCallerIndependent) {
          const arg0 = node.arguments[0]?.getText(sf) ?? ''
          if (!arg0.startsWith('api.')) {
            violations.push(`${file}: dynamic public query ${arg0}`)
          } else {
            const apiPath = arg0.slice('api.'.length)
            checked.push(apiPath)
            violations.push(...convexQueryReadsAuth(apiPath))
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  expect(checked.length).toBeGreaterThanOrEqual(10)
  expect(violations).toEqual([])
})
