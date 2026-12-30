/**
 * Lazily loaded wiring for `usePasskeyAuth`: bundles the flow loader, the
 * page-retirement check, plain-HTTP challenge mutations, and sign-in failure
 * words off `/signin` and `/write` first loads without importing
 * `convex/browser`. Because this module loads before the passkey button leaves
 * its busy state, `failureOf` is already in memory before any tap can fail.
 */
import type { ConvexReactClient } from 'convex/react'
import { passkeyMutation } from '@/components/newcomer/live/passkeyHttp'
import { createPasskeyFlow } from '@/lib/passkey/flow'
import type { CeremonyDeps, PasskeyKind } from './ceremony'
import { startPasskeyLoader, type VisibilityTarget } from './loader'
import { clientRetired } from './pageRetired'
import { passkeySignInFailure } from './signInFailure'
import { passkeysSupported } from './support'

export function startAuthPasskeyLoader(deps: {
  kind: Exclude<PasskeyKind, 'add'>
  convex: ConvexReactClient
  doc: VisibilityTarget
  signIn: CeremonyDeps['signIn']
}) {
  const started = startPasskeyLoader({
    supported: passkeysSupported,
    doc: deps.doc,
    loadFlow: (onStale) =>
      Promise.resolve(
        createPasskeyFlow(deps.kind, {
          // Plain HTTP with no session (components/newcomer/live/passkeyHttp.ts):
          // the page's ConvexReactClient counts requests in flight as unsaved,
          // and avoiding `convex/browser` keeps shared Convex chunking intact.
          convex: {
            mutation: (fn, args) => passkeyMutation(deps.convex.url, fn, args),
          },
          signIn: deps.signIn,
          // A renewal that failed: the button stops reading ready.
          onStale,
          // Creating: a page another account's session retired makes no
          // passkey. The provider's client is the page's gate; a retired
          // page holds a fresh client that is retired too.
          retired: () => clientRetired(deps.convex),
          deploymentUrl: deps.convex.url,
          serverSignedOut: () =>
            (deps.convex as { serverSignedOut?: boolean }).serverSignedOut ===
            true,
        })
      ),
  })
  if (!started) return null
  return { ...started, failureOf: passkeySignInFailure }
}
