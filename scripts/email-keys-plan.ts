/**
 * Reads the saved pages of the email key dry run (`auth:planEmailKeys`, run
 * with `scripts/live-read.ts` into the private folder) and says which
 * accounts the step may key without a person: offline, no network.
 *
 *   bun scripts/email-keys-plan.ts <page-1.json> [<page-2.json> …]
 *
 * It prints counts and account ids only, never an address. An account is
 * keyed by the step only when it has no key and its key belongs to no other
 * account on any page, keyed or not. Two accounts not yet keyed that differ
 * only by case both show `sharesKey: false` in the dry run (the dry run
 * compares with keyed accounts only), so the pages are grouped by key here.
 * Every account in a group of two or more is left for a person.
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { isDeepStrictEqual } from 'node:util'

import { LIVE_WINDOW_FUNCTION_SHAPES } from './lib/live-window'

export type PlanRow = {
  accountId: string
  storedId: string
  key: string
  keyed: boolean
  sharesKey: boolean
}

type PlanPage = {
  rows: PlanRow[]
  startCursor: string | null
  continueCursor: string
  isDone: boolean
}

export type PlanSummary = {
  accounts: number
  keyed: number
  /** Accounts the step may key: no key, and a key no other account has. */
  toKey: string[]
  /** Keys held by two or more accounts, and how many accounts they hold. */
  collisions: number
  collisionAccounts: number
  /** True when the pages form an unbroken chain from the first page to the last. */
  complete: boolean
}

/** A page file that cannot be used; its message is fixed text only. */
class PageError extends Error {}

/**
 * The window tool's own check of `auth:applyEmailKey`'s `accountId`: the
 * helper lists only ids the step's command accepts, and refuses a page
 * whose rows hold anything else there (an address in the wrong field, an
 * edited file).
 */
const accountIdCheck =
  LIVE_WINDOW_FUNCTION_SHAPES['auth:applyEmailKey']!.args.accountId!

/**
 * The JSON object a page file holds. The file also holds the tool's own
 * lines; the result is the text from the first line that starts with "{".
 */
export function pageFromText(text: string): PlanPage {
  const start = text.search(/^\{/m)
  if (start < 0) throw new PageError('No dry run result in this file.')
  let page: {
    rows?: unknown
    startCursor?: unknown
    continueCursor?: unknown
    isDone?: unknown
  }
  try {
    page = JSON.parse(text.slice(start))
  } catch {
    // The parser's own message can quote the text it stopped at, which may
    // be part of an address: a fixed message only.
    throw new PageError('This file is not valid JSON.')
  }
  if (
    !Array.isArray(page.rows) ||
    typeof page.isDone !== 'boolean' ||
    (page.startCursor !== null && typeof page.startCursor !== 'string') ||
    typeof page.continueCursor !== 'string'
  ) {
    throw new PageError('This file is not a page of auth:planEmailKeys.')
  }
  for (const row of page.rows as PlanRow[]) {
    if (
      !row ||
      accountIdCheck(row.accountId) !== null ||
      typeof row.storedId !== 'string' ||
      typeof row.key !== 'string' ||
      typeof row.sharesKey !== 'boolean' ||
      typeof row.keyed !== 'boolean'
    ) {
      throw new PageError('A row is not in the dry run shape.')
    }
  }
  return {
    rows: page.rows as PlanRow[],
    startCursor: page.startCursor,
    continueCursor: page.continueCursor,
    isDone: page.isDone,
  }
}

function allPagesRead(pages: PlanPage[]): boolean {
  const seen = new Set<string | null>()
  let previous: PlanPage | undefined
  for (const page of pages) {
    if (previous && isDeepStrictEqual(previous, page)) continue
    if (
      previous?.isDone ||
      seen.has(page.startCursor) ||
      page.startCursor !== (previous?.continueCursor ?? null)
    )
      return false
    seen.add(page.startCursor)
    if (!page.isDone && (!page.continueCursor || seen.has(page.continueCursor)))
      return false
    previous = page
  }
  return previous?.isDone === true
}

export function summarizePlan(pages: PlanPage[]): PlanSummary {
  const complete = allPagesRead(pages)
  const byId = new Map<string, PlanRow>()
  for (const page of pages)
    for (const row of page.rows) byId.set(row.accountId, row)
  const rows = [...byId.values()]
  const byKey = new Map<string, PlanRow[]>()
  for (const row of rows)
    byKey.set(row.key, [...(byKey.get(row.key) ?? []), row])
  const groups = [...byKey.values()].filter((group) => group.length > 1)
  return {
    accounts: rows.length,
    keyed: rows.filter((row) => row.keyed).length,
    toKey: complete
      ? rows
          .filter(
            (row) =>
              !row.keyed && !row.sharesKey && byKey.get(row.key)!.length === 1
          )
          .map((row) => row.accountId)
          .sort()
      : [],
    collisions: groups.length,
    collisionAccounts: groups.reduce((n, group) => n + group.length, 0),
    complete,
  }
}

export function runEmailKeysPlan(files: string[]): number {
  if (files.length === 0) {
    console.error('Usage: bun scripts/email-keys-plan.ts <page.json> …')
    return 2
  }
  const pages: PlanPage[] = []
  for (const [index, file] of files.entries()) {
    try {
      pages.push(pageFromText(fs.readFileSync(file, 'utf8')))
    } catch (error) {
      // Only this file's own fixed messages, or that it cannot be read: never
      // a stack or a parser message, which could quote part of an address.
      // The file is named by its place in the list, not its path: a path can
      // hold an address too.
      const own =
        error instanceof PageError ? error.message : 'It cannot be read.'
      console.error(
        `Page file ${index + 1}: ${own} No account IDs can be used.`
      )
      return 1
    }
  }
  const summary = summarizePlan(pages)
  console.log(
    [
      `Accounts: ${summary.accounts} (keyed: ${summary.keyed}).`,
      `To key: ${summary.toKey.length}.`,
      `Shared keys left for a person: ${summary.collisions} (${summary.collisionAccounts} accounts).`,
      summary.complete
        ? 'All pages read.'
        : 'Read every page in order, starting with a null cursor. No account IDs can be used yet.',
      ...summary.toKey,
    ].join('\n')
  )
  return summary.complete ? 0 : 1
}

const scriptPath = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (scriptPath === fileURLToPath(import.meta.url)) {
  process.exitCode = runEmailKeysPlan(process.argv.slice(2))
}
