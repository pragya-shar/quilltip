/**
 * Makes the smaller copies of published articles' covers, for phones
 * (`convex/coverCopies.ts`). One cover at a time: read it, make a JPEG at
 * most 1,100 px wide here, hand it to the deployment. The cover itself is
 * never changed, a cover that has its copy is left alone, so the script can
 * run again, and a draft's cover is not read.
 *
 *   bun scripts/covers/small-cover-copies.ts            # dry run
 *   bun scripts/covers/small-cover-copies.ts --apply
 *
 * It changes the deployment the Convex CLI is pointed at, and the operational
 * network guard checks that target first (docs/operations/cover-copies.md).
 *
 * It prints counts and sizes only: no title, address or id, also when a step
 * fails.
 */
import { copyScript, jpegCopyOf, runCopyScript } from '../lib/picture-copies'

/** A 390 px phone draws the cover over 1,170 of its own pixels. */
const MAX_WIDTH = 1100
/** At 75, a smooth colour shows faint bands; at 85 they are fainter. */
const QUALITY = 0.85

/** The whole cover, upright, never larger than it is, as JPEG. */
export const smallCopyOf = (cover: Buffer) =>
  jpegCopyOf(cover, QUALITY, (upright) =>
    upright.resize({ width: MAX_WIDTH, withoutEnlargement: true })
  )

export const main = copyScript({
  script: 'scripts/covers/small-cover-copies.ts',
  operation: 'small cover copies',
  module: 'coverCopies',
  kind: 'covers',
  address: (todo: { articleId: string; cover: string }) => todo.cover,
  copyOf: smallCopyOf,
})

if (import.meta.main) runCopyScript(main)
