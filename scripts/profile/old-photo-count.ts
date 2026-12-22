/**
 * Counts the files of profile photos that were changed or removed before the
 * file went with the photo (`deleteOldPhoto`, convex/lib/uploadReferences.ts).
 * It reads, compares on this machine and prints numbers. It deletes nothing
 * and has no option that does.
 *
 *   bun scripts/profile/old-photo-count.ts
 *
 * It prints no name, address or id, also when a step fails. The operational
 * network guard checks the target first (docs/operations/old-photos.md).
 */
import {
  convexRunEnv,
  runConvex,
  type ConvexCli,
} from '../chain/backfill-events'
import {
  NetworkGuardError,
  assertScriptTestnetOnly,
} from '../lib/network-guard'
import { convexCaller } from './convexCaller'

type StoredFile = {
  file: string
  address: string | null
  bytes: number
  used: boolean
  recorded: boolean
}
type Paged = { cursor: string; done: boolean }

const KINDS = {
  shown: 'Shown by an account now',
  article: 'Not a profile photo now, but used by an article',
  recordedUse: 'Recorded as used, with no page that shows it',
  unused: 'Used by nothing, and every use since the upload is recorded',
  unusedOld: 'Used by nothing today, from before uses were recorded',
  gone: 'Already deleted',
} as const
type Kind = keyof typeof KINDS

/** The address without what follows the path, as uses are recorded. */
function plain(address: string): string {
  try {
    const url = new URL(address)
    return url.origin + url.pathname
  } catch {
    return address
  }
}

export async function main(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  convex: ConvexCli = runConvex,
  print: (line: string) => void = console.log
): Promise<number> {
  if (argv.length > 0) {
    print('Usage: bun scripts/profile/old-photo-count.ts')
    return 2
  }
  const guard = assertScriptTestnetOnly('old photo count', env)
  const call = convexCaller('photoFiles', convex, convexRunEnv(env))
  const readAll = <Page extends Paged>(name: string): Page[] => {
    const pages: Page[] = []
    let cursor: string | null = null
    for (;;) {
      const page: Page = call<Page>(name, { cursor })
      pages.push(page)
      if (page.done) return pages
      cursor = page.cursor
    }
  }
  const addresses = (name: string) =>
    new Set(
      readAll<Paged & { addresses: string[] }>(name).flatMap((page) =>
        page.addresses.map(plain)
      )
    )

  print(
    `COUNT ONLY, nothing is written: ${guard.convexDeployments.join(', ') || 'local backend'}`
  )
  const files = new Map(
    readAll<Paged & { files: StoredFile[] }>('files')
      .flatMap((page) => page.files)
      .map((entry) => [entry.file, entry])
  )
  const shown = addresses('accounts')
  const inArticles = addresses('articles')

  const kindOf = (entry: StoredFile): Kind => {
    if (entry.address === null) return 'gone'
    if (shown.has(plain(entry.address))) return 'shown'
    if (inArticles.has(plain(entry.address))) return 'article'
    if (entry.used) return 'recordedUse'
    return entry.recorded ? 'unused' : 'unusedOld'
  }
  const sums = new Map<Kind, { count: number; bytes: number }>()
  for (const entry of files.values()) {
    const kind = kindOf(entry)
    const sum = sums.get(kind) ?? { count: 0, bytes: 0 }
    sums.set(kind, { count: sum.count + 1, bytes: sum.bytes + entry.bytes })
  }
  print(`Files recorded as profile photos: ${files.size}.`)
  for (const kind of Object.keys(KINDS) as Kind[]) {
    const { count, bytes } = sums.get(kind) ?? { count: 0, bytes: 0 }
    print(`${KINDS[kind]}: ${count} (${Math.round(bytes / 1024)} KB).`)
  }
  return 0
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      // The guard's refusals and this script's own errors hold no address.
      console.error(error instanceof Error ? error.message : 'It failed.')
      process.exit(error instanceof NetworkGuardError ? 3 : 1)
    })
}
