import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

// Pin the SDK boundary, not the local spelling of an imported identity reader.
// The sign-in lifecycle uses previousSessionId only to replace an old session.
function violations(file: string, source: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const issues: string[] = []
  function visit(node: ts.Node) {
    const reject = () =>
      issues.push(
        file +
          ':' +
          (tree.getLineAndCharacterOfPosition(node.getStart()).line + 1)
      )
    if (
      ts.isStringLiteralLike(node) &&
      node.text.startsWith('@convex-dev/auth/server')
    ) {
      const decl = node.parent
      const bindings =
        ts.isImportDeclaration(decl) && decl.importClause?.namedBindings
      if (
        !bindings ||
        !ts.isNamedImports(bindings) ||
        !ts.isImportDeclaration(decl) ||
        decl.importClause?.name
      )
        reject()
      else
        for (const item of bindings.elements) {
          const name = (item.propertyName ?? item.name).text
          // fundingStore.owner checks session existence and expiry directly so
          // a retired session returns `blocked` instead of throwing, leaving
          // signer checks to the caller-supplied policy.
          const allowed =
            [
              'authTables',
              'convexAuth',
              'ConvexAuthConfig',
              'retrieveAccount',
            ].includes(name) ||
            (file === 'convex/lib/sponsor/fundingStore.ts' &&
              ['getAuthUserId', 'getAuthSessionId'].includes(name))
          if (!allowed) reject()
        }
    }
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      ['getUserIdentity', 'getUserId', 'getSessionId'].includes(node.text)
    )
      reject()
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      node.text === 'callerSignedIn'
    ) {
      const allowed =
        ['convex/auth.ts', 'convex/passkeys.ts'].includes(file) &&
        ((ts.isImportSpecifier(node.parent) && !node.parent.propertyName) ||
          (ts.isCallExpression(node.parent) &&
            node.parent.expression === node &&
            (file === 'convex/auth.ts'
              ? ts
                  .findAncestor(node, ts.isVariableDeclaration)
                  ?.name.getText(tree) === 'signedInCaller'
              : ts.findAncestor(node, ts.isFunctionDeclaration)?.name?.text ===
                'refuseSignedIn')))
      if (!allowed) reject()
    }
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      node.text === 'previousSessionId'
    ) {
      const allowed =
        file === 'convex/passkeys.ts' &&
        ((ts.isImportSpecifier(node.parent) && !node.parent.propertyName) ||
          (ts.isCallExpression(node.parent) &&
            node.parent.expression === node &&
            tree.text.slice(node.parent.getStart(), node.parent.end) ===
              'previousSessionId(ctx)' &&
            ts.findAncestor(node, ts.isFunctionDeclaration)?.name?.text ===
              'bindSession'))
      if (!allowed) reject()
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return issues
}

it('keeps application identity reads in the live session adapter', () => {
  const files = readdirSync('convex', { recursive: true, encoding: 'utf8' })
    .map((name) => join('convex', name).replaceAll('\\', '/'))
    .filter(
      (file) =>
        /\.[cm]?[jt]sx?$/.test(file) &&
        !file.includes('/_generated/') &&
        file !== 'convex/lib/liveSession.ts'
    )
  expect(files).toContain('convex/balance.ts')
  expect(
    files.flatMap((file) => violations(file, readFileSync(file, 'utf8')))
  ).toEqual([])
})

it.each([
  "import {getAuthUserId as reader} from '@convex-dev/auth/server'",
  "import * as auth from '@convex-dev/auth/server'",
  "export { getAuthSessionId } from '@convex-dev/auth/server'",
  "await import('@convex-dev/auth/server')",
  'ctx.auth.getUserIdentity()',
  'auth.getUserId(ctx)',
  'auth.getSessionId(ctx)',
  'const {getUserIdentity: read} = ctx.auth',
  "ctx.auth['getUserIdentity']()",
  'previousSessionId(ctx)',
  'callerSignedIn(ctx)',
])('flags an unchecked identity dependency: %s', (source) => {
  expect(violations('convex/example.ts', source)).not.toEqual([])
})
