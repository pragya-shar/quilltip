/**
 * Every sentence the Pocket's files can show, and every one in the shared
 * copy (`lib/copy`), for a test that holds a rule about their words and not
 * one screen.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const FOLDERS = ['components/pocket', 'lib/pocket', 'lib/addMoney']

const filesIn = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return filesIn(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })

/** Every piece of text a file can show, without its comments. */
export function textsOf(name: string, source: string): string[] {
  const texts: string[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isJsxText(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    )
      texts.push(node.text.replace(/\s+/g, ' ').trim())
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true))
  return texts
}

const textsIn = (folders: string[]): string[] =>
  folders
    .flatMap(filesIn)
    .flatMap((path) => textsOf(path, readFileSync(path, 'utf8')))

export const pocketTexts = (): string[] => textsIn(FOLDERS)

export const sharedTexts = (): string[] => textsIn(['lib/copy'])
