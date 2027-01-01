/**
 * The You fixture's stand-in backend, kept in localStorage so a reload sees
 * the same "server". It answers the functions You reads and calls, with the
 * same rules as Convex (the handle rule, a taken handle, the caller only),
 * and records every write. Tests drive it through `window.__you`.
 */
import { handleFormatError } from '../../../lib/profile/handleRules'
import type { PasskeyBackupSummary } from '../../../lib/passkey/backupAnswers'
import {
  profileBioError,
  profileNameError,
} from '../../../lib/profile/profileRules'
import { writerLinks, writerLinksError } from '../../../lib/profile/writerLinks'

export type YouState = {
  user: {
    name: string
    username: string
    bio: string
    avatar: string | null
    links?: string[]
    /** The account is a passkey account (users.getCurrentUser); null: the
     * backend leaves the field out. */
    passkeyAccount?: boolean | null
    /** The account's passkeys in short, as the server sends them. */
    passkeyBackup?: PasskeyBackupSummary
  } | null
  /** Handles other people hold. */
  taken: string[]
  latencyMs: number
  /** How long the answer about a handle takes; null: none comes yet. */
  handleMs: number | null
  /** The next call of this function fails (once). */
  failNext: string | null
  /** The next photo upload fails (once). */
  failUpload: boolean
  calls: { name: string; args: unknown }[]
  /** Feedback sent this hour (the server allows five). */
  feedbackThisHour: number
}

const KEY = 'qt-you-backend'
const listeners = new Set<() => void>()
let version = 0

function fresh(): YouState {
  return {
    user: { name: 'Kim Moreau', username: 'kim', bio: '', avatar: null },
    taken: ['noor'],
    latencyMs: 300,
    handleMs: 0,
    failNext: null,
    failUpload: false,
    calls: [],
    feedbackThisHour: 0,
  }
}

function load(): YouState {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return JSON.parse(raw) as YouState
  } catch {
    // A fresh backend.
  }
  return fresh()
}

let state = load()

function save() {
  localStorage.setItem(KEY, JSON.stringify(state))
  version++
  listeners.forEach((l) => l())
}

export const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
export const getVersion = () => version
export const current = () => state
export function reset(apply?: (s: YouState) => void) {
  state = fresh()
  apply?.(state)
  save()
}
export function update(apply: (s: YouState) => void) {
  apply(state)
  save()
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** The address the stand-in storage gives a stored photo: the fixture has
 * no storage origin, so a site image, the other kind an avatar may draw. */
export const PHOTO_URL = '/images/quilltip-logo.png'

const refuse = (message: string): never => {
  throw Object.assign(new Error(message), { data: message })
}

/** Handles asked about while the answer takes time, and whether it is there. */
const asked = new Map<string, boolean>()

export function query(name: string, args: Record<string, unknown>): unknown {
  const user = state.user
  switch (name) {
    case 'users:getCurrentUser':
      return user
        ? {
            _id: 'user-kim',
            email: 'kim@example.test',
            ...user,
            // Left out, as a backend older than the field answers.
            ...(user.passkeyAccount === null
              ? {}
              : { passkeyAccount: user.passkeyAccount === true }),
          }
        : null
    case 'handles:checkHandle': {
      if (!user) return undefined
      const handle = String(args.handle).trim()
      if (state.handleMs !== 0 && !asked.get(handle)) {
        if (state.handleMs !== null && !asked.has(handle)) {
          asked.set(handle, false)
          setTimeout(() => {
            asked.set(handle, true)
            save()
          }, state.handleMs)
        }
        return undefined
      }
      if (handle === user.username) return { status: 'current' }
      const message = handleFormatError(handle)
      if (message) return { status: 'invalid', message }
      return state.taken.includes(handle.toLowerCase())
        ? { status: 'taken' }
        : { status: 'available' }
    }
  }
  return undefined
}

export async function mutate(
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  state.calls.push({ name, args })
  save()
  await wait(state.latencyMs)
  if (!state.user)
    refuse(
      name === 'feedback:submit'
        ? 'Log in to send feedback.'
        : 'Not authenticated'
    )
  if (state.failNext === name) {
    update((s) => void (s.failNext = null))
    throw new Error('[CONVEX M] Server Error')
  }
  const user = state.user!
  switch (name) {
    case 'users:updateProfile': {
      const next = { ...user }
      if (typeof args.name === 'string') {
        const message = profileNameError(args.name)
        if (message) refuse(message)
        next.name = args.name.trim()
      }
      if (typeof args.bio === 'string') {
        const message = profileBioError(args.bio)
        if (message) refuse(message)
        next.bio = args.bio.trim()
      }
      if (Array.isArray(args.links)) {
        const message = writerLinksError(args.links as string[])
        if (message) refuse(message)
        next.links = writerLinks(args.links)
      }
      // As convex/users.ts: the profile update takes no photo.
      if ('avatar' in args)
        refuse(
          'Object contains extra field `avatar` that is not in the validator.'
        )
      update((s) => void (s.user = next))
      return next
    }
    // As convex/uploads.ts: the photo is set from an upload the caller owns.
    case 'uploads:updateUserAvatar':
      update((s) => void (s.user = { ...user, avatar: PHOTO_URL }))
      return { url: PHOTO_URL }
    case 'users:clearAvatar':
      update((s) => void (s.user = { ...user, avatar: null }))
      return null
    case 'feedback:submit': {
      // As convex/feedback.ts: 10 to 2,000 characters, five an hour.
      const message = String(args.message).trim()
      if (message.length < 10)
        refuse('Write at least 10 characters so we can act on it.')
      if (message.length > 2000) refuse('Keep feedback under 2,000 characters.')
      if (state.feedbackThisHour >= 5)
        refuse(
          "You've sent a lot of feedback this hour. Try again in 42 minutes."
        )
      update((s) => void (s.feedbackThisHour += 1))
      return { ok: true }
    }
    case 'handles:changeHandle': {
      const handle = String(args.handle).trim()
      const message = handleFormatError(handle)
      if (message) refuse(message)
      if (state.taken.includes(handle.toLowerCase()))
        refuse('That handle is taken.')
      update((s) => void (s.user = { ...user, username: handle }))
      return { username: handle }
    }
  }
  return null
}
