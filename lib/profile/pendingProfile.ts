/**
 * Profile edits sent but not yet confirmed by the server, shown in place of
 * the saved values so a change shows at once. A failed save takes its edit
 * out again, so the saved value returns. Memory only: a reload shows what
 * the server has.
 */
export type ProfileFields = {
  name: string
  bio: string
  username: string
  /** The photo's address; null for none. */
  avatar: string | null
  /** The writer's own links, in their order. */
  links: string[]
}

export type PendingProfile = Partial<ProfileFields>

let pending: PendingProfile = {}
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())

export const pendingProfile = {
  get: (): PendingProfile => pending,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  set(fields: PendingProfile) {
    pending = { ...pending, ...fields }
    emit()
  },
  /** Takes these fields' edits out (saved, or failed). */
  drop(keys: readonly (keyof ProfileFields)[]) {
    const next = { ...pending }
    for (const key of keys) delete next[key]
    pending = next
    emit()
  },
  clear() {
    pending = {}
    emit()
  },
}

/** The saved fields with any pending edit on top. */
export function withPending(
  saved: ProfileFields,
  edits: PendingProfile
): ProfileFields {
  return { ...saved, ...edits }
}
