/** lib/upload for the You fixture: an upload that answers after the
 * backend's latency with a data address, or fails when told to. */
import * as backend from './backend'

export async function compressImage(file: File) {
  return file
}

const PHOTO =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#7a9"/></svg>'
  )

export async function uploadAvatarFile(_file: File, _convex: unknown) {
  await new Promise((r) => setTimeout(r, backend.current().latencyMs))
  if (backend.current().failUpload) {
    backend.update((s) => void (s.failUpload = false))
    return { success: false, error: 'The upload did not finish.' }
  }
  return { success: true, url: PHOTO }
}
