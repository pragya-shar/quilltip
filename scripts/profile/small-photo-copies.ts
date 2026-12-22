/**
 * Makes the small copies of the profile photos that were stored before
 * uploads were made small (#405, `convex/photoCopies.ts`). One photo at a
 * time: read it, make a 256 px JPEG here, hand it to the deployment. The
 * photo itself is never changed, and a photo that has its copy is left alone,
 * so the script can run again.
 *
 *   bun scripts/profile/small-photo-copies.ts            # dry run
 *   bun scripts/profile/small-photo-copies.ts --apply
 *
 * It changes the deployment the Convex CLI is pointed at, and the operational
 * network guard checks that target first (docs/operations/photo-copies.md).
 *
 * It prints counts and sizes only: no name, address or id, also when a step
 * fails.
 */
import sharp from 'sharp'

import { AVATAR_UPLOAD } from '../../lib/imageShrink'
import {
  convexRunEnv,
  runConvex,
  type ConvexCli,
} from '../chain/backfill-events'
import {
  NetworkGuardError,
  assertScriptTestnetOnly,
} from '../lib/network-guard'

type EnvLike = Record<string, string | undefined>
type FetchPhoto = (address: string) => Promise<Buffer>

const OPERATION = 'small photo copies'

/** Why a photo keeps no copy: the pages go on showing the photo itself. */
export const SKIPS = {
  transparent: 'with a transparent part',
  moving: 'that move',
  notSmaller: 'whose copy would save less than half',
  unreadable: 'that could not be read',
  changed: 'changed while the copy was made',
} as const
type Skip = keyof typeof SKIPS

/**
 * The copy of one photo, by the rule for new photos (`AVATAR_UPLOAD`): the
 * centre square, upright, at most 256 px, as JPEG. A transparent or a moving
 * photo would look different as a JPEG, so it gets none.
 */
export async function smallCopyOf(photo: Buffer): Promise<Buffer | Skip> {
  try {
    const { width, height, pages = 1 } = await sharp(photo).metadata()
    if (pages > 1) return 'moving'
    if (!(await sharp(photo).stats()).isOpaque) return 'transparent'
    const side = Math.min(AVATAR_UPLOAD.maxWidth, width, height)
    const copy = await sharp(photo)
      .autoOrient()
      .resize(side, side, { fit: 'cover', position: 'centre' })
      .jpeg({ quality: AVATAR_UPLOAD.quality * 100, mozjpeg: true })
      .toBuffer()
    return copy.byteLength * 2 <= photo.byteLength ? copy : 'notSmaller'
  } catch {
    return 'unreadable'
  }
}

const fetchPhoto: FetchPhoto = async (address) => {
  const answer = await fetch(address, { signal: AbortSignal.timeout(30_000) })
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`)
  return Buffer.from(await answer.arrayBuffer())
}

type Page = {
  photos: number
  copied: number
  elsewhere: number
  todo: { userId: string; photo: string }[]
  cursor: string
  done: boolean
}

const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`

export async function main(
  argv: string[],
  env: EnvLike = process.env,
  convex: ConvexCli = runConvex,
  read: FetchPhoto = fetchPhoto,
  print: (line: string) => void = console.log
): Promise<number> {
  const apply = argv.includes('--apply')
  if (argv.some((arg) => arg !== '--apply')) {
    print('Usage: bun scripts/profile/small-photo-copies.ts [--apply]')
    return 2
  }
  // The guard runs before anything else.
  const guard = assertScriptTestnetOnly(OPERATION, env)
  const target = convexRunEnv(env)

  /** The CLI's own words can hold the arguments, so they are not printed. */
  const run = <Result>(name: string, args: object): Result => {
    const answer = convex(
      ['run', `photoCopies:${name}`, JSON.stringify(args)],
      target
    )
    if (answer.status !== 0)
      throw new Error(
        `photoCopies:${name} failed (exit ${answer.status}). Nothing after it ran; the script can run again.`
      )
    try {
      return JSON.parse(answer.stdout) as Result
    } catch {
      throw new Error(`photoCopies:${name} gave no readable answer.`)
    }
  }
  const readAll = () => {
    const all = { photos: 0, copied: 0, elsewhere: 0, todo: [] as Page['todo'] }
    let cursor: string | null = null
    for (;;) {
      const page: Page = run<Page>('page', { cursor })
      all.photos += page.photos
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
    `Photos: ${before.photos}. With a copy: ${before.copied}. Not in this storage: ${before.elsewhere}. Without a copy: ${before.todo.length}.`
  )

  let made = 0
  let photoBytes = 0
  let copyBytes = 0
  const skipped = new Map<Skip, number>()
  const skip = (why: Skip) => skipped.set(why, (skipped.get(why) ?? 0) + 1)
  for (const { userId, photo } of before.todo) {
    const original = await read(photo.trim()).catch(() => null)
    const copy = original ? await smallCopyOf(original) : 'unreadable'
    if (!original || typeof copy === 'string') {
      skip(typeof copy === 'string' ? copy : 'unreadable')
      continue
    }
    if (apply) {
      const result = run<string>('store', {
        userId,
        photo,
        jpeg: copy.toString('base64'),
      })
      if (result === 'changed') {
        skip('changed')
        continue
      }
    }
    made++
    photoBytes += original.byteLength
    copyBytes += copy.byteLength
  }
  print(
    `${apply ? 'Copies made' : 'Copies to make'}: ${made} (${kb(photoBytes)} of photos, ${kb(copyBytes)} of copies).`
  )
  for (const [why, count] of skipped) print(`Skipped: ${count} ${SKIPS[why]}.`)

  if (apply) {
    const after = readAll()
    print(
      `Now: ${after.photos} photos, ${after.copied} with a copy, ${after.todo.length} without.`
    )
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
