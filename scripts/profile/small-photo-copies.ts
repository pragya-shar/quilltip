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
import { AVATAR_UPLOAD } from '../../lib/imageShrink'
import { copyScript, jpegCopyOf, runCopyScript } from '../lib/picture-copies'

/**
 * The copy of one photo, by the rule for new photos (`AVATAR_UPLOAD`): the
 * centre square, upright, at most 256 px, as JPEG.
 */
export const smallCopyOf = (photo: Buffer) =>
  jpegCopyOf(photo, AVATAR_UPLOAD.quality, (upright, { width, height }) => {
    const side = Math.min(AVATAR_UPLOAD.maxWidth, width, height)
    return upright.resize(side, side, { fit: 'cover', position: 'centre' })
  })

export const main = copyScript({
  script: 'scripts/profile/small-photo-copies.ts',
  operation: 'small photo copies',
  module: 'photoCopies',
  kind: 'photos',
  address: (todo: { userId: string; photo: string }) => todo.photo,
  copyOf: smallCopyOf,
})

if (import.meta.main) runCopyScript(main)
