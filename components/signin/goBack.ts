import { QUIET_WAIT_MS, REFRESH_START_WAIT_MS } from '@/lib/auth/leaveWhenQuiet'
import { sameSitePath } from '@/lib/auth/returnPath'
import { resolvedPath, servedByShellHere } from '@/lib/routing/legacyRoutes'

/** How /signin goes back once signed in. */
export type GoBackPlan =
  | { kind: 'in-app'; target: string }
  | {
      kind: 'full-load'
      target: string
      /** The most it waits in all. */
      limitMs: number
      /** How long a quiet page waits for the token refresh to begin. */
      awaitGuardMs: number
    }

/**
 * Decided and reached on the same, resolved path: inside the app when this
 * build's shell serves it and it has no fragment, else a full page load
 * that waits for the auth library's token refresh to begin and end. Pure
 * but for the build's route tree, which `shellServes` stands for.
 */
export function goBackPlan(
  destination: string,
  shellServes: (path: string) => boolean = servedByShellHere
): GoBackPlan {
  // Checked again after resolving: what is reached is the resolved path.
  const target = sameSitePath(resolvedPath(destination) ?? '/')
  // A fragment (#839) goes by a full load too: Next.js 16.4 adds it a
  // second time on an in-app move to a route it fetches for the first time
  // ("/pocket#a" became "/pocket#a#a"); a browser load keeps it as it is.
  return shellServes(target) && !target.includes('#')
    ? { kind: 'in-app', target }
    : {
        kind: 'full-load',
        target,
        limitMs: QUIET_WAIT_MS,
        awaitGuardMs: REFRESH_START_WAIT_MS,
      }
}
