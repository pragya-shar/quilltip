/** lib/upload for the You fixture: an upload that, after the backend's
 * latency, sets the photo on the account through the fixture's
 * `uploads:updateUserAvatar` (as the real upload does), or fails when
 * told to. */
import * as backend from './backend'

export async function compressImage(file: File) {
  return file
}

export async function uploadAvatarFile(file: File, _convex: unknown) {
  await new Promise((r) => setTimeout(r, backend.current().latencyMs))
  if (backend.current().failUpload) {
    backend.update((s) => void (s.failUpload = false))
    return { success: false, error: 'The upload did not finish.' }
  }
  await backend.mutate('uploads:updateUserAvatar', {
    storageId: 'stored-photo',
    fileName: file.name,
  })
  return { success: true, url: backend.PHOTO_URL }
}
