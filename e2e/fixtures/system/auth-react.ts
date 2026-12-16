/**
 * @convex-dev/auth/react for fixtures with no sign-in of their own (the
 * article, the editor): the code that asks for it loads, and a sign-in or
 * sign-out it starts is refused, as with no backend.
 */
const refused = async () => {
  throw new Error('No sign-in in this fixture')
}

export function useAuthActions() {
  return { signIn: refused, signOut: refused }
}

/** No session here: no token. */
export function useAuthToken(): string | null {
  return null
}
