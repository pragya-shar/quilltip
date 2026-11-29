/**
 * The intents Write hands the sign-in sheet: Publish pressed signed out
 * (`publish`: "Publish on Quilltip"), and signing in to save a draft the
 * account does not have yet (`draft`: "Save this draft"). They are the
 * sign-in package's own builders; the page takes them back after sign-in
 * with `useResumedIntent`.
 */
export { draftIntent, publishIntent } from '@/lib/auth/intent'
