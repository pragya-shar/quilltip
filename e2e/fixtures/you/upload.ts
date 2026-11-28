/** lib/upload for the You fixture: an upload that answers after the
 * backend's latency with a stored image's address, or fails when told to.
 * The fixture has no storage origin, so it answers with a site image path,
 * the other kind of address an avatar may draw. */
import * as backend from './backend'

export async function compressImage(file: File) {
  return file
}

const PHOTO = '/images/quilltip-logo.png'

export async function uploadAvatarFile(_file: File, _convex: unknown) {
  await new Promise((r) => setTimeout(r, backend.current().latencyMs))
  if (backend.current().failUpload) {
    backend.update((s) => void (s.failUpload = false))
    return { success: false, error: 'The upload did not finish.' }
  }
  return { success: true, url: PHOTO }
}
