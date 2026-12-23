/**
 * The part the picture copy scripts share (profile photos,
 * `scripts/profile/small-photo-copies.ts`; article covers,
 * `scripts/covers/small-cover-copies.ts`): read each stored picture, make a
 * smaller JPEG here, hand it to the deployment. The picture itself is never
 * changed, and one that has its copy is left alone, so a script can run
 * again.
 *
 * It prints counts and sizes only: no name, address or id, also when a step
 * fails.
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import sharp, { type Sharp } from 'sharp'

import { convexRunEnv, type ConvexCli } from '../chain/backfill-events'
import { convexCaller } from '../profile/convexCaller'
import { NetworkGuardError, assertScriptTestnetOnly } from './network-guard'

type EnvLike = Record<string, string | undefined>
export type FetchPicture = (address: string) => Promise<Buffer>

/** Why a picture keeps no copy: the pages go on showing the picture itself. */
const SKIPS = {
  transparent: 'with a transparent part',
  moving: 'that move',
  notSmaller: 'whose copy would save less than half',
  unreadable: 'that could not be read',
  changed: 'changed while the copy was made',
  present: 'that got their copy from another run',
} as const
export type Skip = keyof typeof SKIPS

/**
 * The copy of one picture, upright, as JPEG. A transparent or a moving
 * picture would look different as a JPEG, so it gets none.
 */
export async function jpegCopyOf(
  picture: Buffer,
  quality: number,
  shape: (upright: Sharp, size: { width: number; height: number }) => Sharp
): Promise<Buffer | Skip> {
  try {
    const { width, height, pages = 1 } = await sharp(picture).metadata()
    if (pages > 1) return 'moving'
    if (!(await sharp(picture).stats()).isOpaque) return 'transparent'
    const copy = await shape(sharp(picture).autoOrient(), { width, height })
      .jpeg({ quality: quality * 100, mozjpeg: true })
      .toBuffer()
    return copy.byteLength * 2 <= picture.byteLength ? copy : 'notSmaller'
  } catch {
    return 'unreadable'
  }
}

const fetchPicture: FetchPicture = async (address) => {
  const answer = await fetch(address, { signal: AbortSignal.timeout(30_000) })
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`)
  return Buffer.from(await answer.arrayBuffer())
}

const FROM_INPUT = fileURLToPath(
  new URL('./convex-from-input.mjs', import.meta.url)
)
/** `runConvex` with the last argument off the command line: it holds a
 * picture, and Linux allows one argument 128 KiB. */
const convexFromInput: ConvexCli = (args, env) => {
  const result = spawnSync('node', [FROM_INPUT, ...args.slice(0, -1)], {
    env: env as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
    input: args.at(-1),
  })
  return {
    status: result.status,
    stdout: (result.stdout ?? '').trim(),
    stderr: (result.stderr ?? '').trim(),
  }
}

type Page<Kind extends string, Todo> = Record<Kind, number> & {
  copied: number
  elsewhere: number
  todo: Todo[]
  cursor: string
  done: boolean
}

type Copies<Kind extends string, Todo> = {
  /** The script's own path, for its usage line. */
  script: string
  /** What the network guard calls it. */
  operation: string
  /** The Convex module with `page` and `store`. */
  module: string
  /** The page's own count, and the word for the pictures: "photos". */
  kind: Kind
  address: (todo: Todo) => string
  copyOf: (picture: Buffer) => Promise<Buffer | Skip>
}

const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`

/** The script's own `main`: a dry run without `--apply`. */
export function copyScript<Kind extends string, Todo extends object>({
  script,
  operation,
  module,
  kind,
  address,
  copyOf,
}: Copies<Kind, Todo>) {
  const Kinds = kind[0]!.toUpperCase() + kind.slice(1)
  return async function main(
    argv: string[],
    env: EnvLike = process.env,
    convex: ConvexCli = convexFromInput,
    read: FetchPicture = fetchPicture,
    print: (line: string) => void = console.log
  ): Promise<number> {
    const apply = argv.includes('--apply')
    if (argv.some((arg) => arg !== '--apply')) {
      print(`Usage: bun ${script} [--apply]`)
      return 2
    }
    // The guard runs before anything else.
    const guard = assertScriptTestnetOnly(operation, env)
    const run = convexCaller(module, convex, convexRunEnv(env))
    const readAll = () => {
      const all = { count: 0, copied: 0, elsewhere: 0, todo: [] as Todo[] }
      let cursor: string | null = null
      for (;;) {
        const page: Page<Kind, Todo> = run<Page<Kind, Todo>>('page', { cursor })
        all.count += page[kind]
        all.copied += page.copied
        all.elsewhere += page.elsewhere
        all.todo.push(...page.todo)
        if (page.done) return all
        cursor = page.cursor
      }
    }

    print(
      `${apply ? 'APPLY' : 'DRY RUN, nothing is written'}: ${guard.convexDeployments.join(', ') || 'local backend'}`
    )
    const before = readAll()
    print(
      `${Kinds}: ${before.count}. With a copy: ${before.copied}. Not in this storage: ${before.elsewhere}. Without a copy: ${before.todo.length}.`
    )

    let made = 0
    let pictureBytes = 0
    let copyBytes = 0
    const skipped = new Map<Skip, number>()
    const skip = (why: Skip) => skipped.set(why, (skipped.get(why) ?? 0) + 1)
    for (const todo of before.todo) {
      const original = await read(address(todo).trim()).catch(() => null)
      const copy = original ? await copyOf(original) : 'unreadable'
      if (!original || typeof copy === 'string') {
        skip(typeof copy === 'string' ? copy : 'unreadable')
        continue
      }
      if (apply) {
        const result = run<'saved' | 'changed' | 'present'>('store', {
          ...todo,
          jpeg: copy.toString('base64'),
        })
        if (result !== 'saved') {
          skip(result)
          continue
        }
      }
      made++
      pictureBytes += original.byteLength
      copyBytes += copy.byteLength
    }
    print(
      `${apply ? 'Copies made' : 'Copies to make'}: ${made} (${kb(pictureBytes)} of ${kind}, ${kb(copyBytes)} of copies).`
    )
    for (const [why, count] of skipped)
      print(`Skipped: ${count} ${SKIPS[why]}.`)

    if (apply) {
      const after = readAll()
      print(
        `Now: ${after.count} ${kind}, ${after.copied} with a copy, ${after.todo.length} without.`
      )
    }
    return 0
  }
}

/** Runs a script's `main` from the command line. */
export function runCopyScript(main: (argv: string[]) => Promise<number>) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      // The guard's refusals and the scripts' own errors hold no address.
      console.error(error instanceof Error ? error.message : 'It failed.')
      process.exit(error instanceof NetworkGuardError ? 3 : 1)
    })
}
