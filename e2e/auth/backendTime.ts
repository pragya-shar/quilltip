/**
 * The local backend stops a function after one second, and a sign-up or a
 * sign-in hashes a password: a slow CI machine can pass that limit while a
 * test is still being set up.
 */
export const BACKEND_TIMED_OUT =
  /Function execution timed out \(maximum duration: \d+(\.\d+)?s\)/

const TRIES = 3

/**
 * Makes a setup call, and makes it again when the backend's time limit
 * stopped it: three tries in all. Any other failure is thrown at once, and
 * so is the third time-out. For setting a test up only, never for what a
 * test checks.
 *
 * A call that was stopped wrote nothing, or wrote and was stopped before
 * it answered, so `call` must be safe to make twice: a sign-up takes a new
 * email on each `attempt`.
 */
export async function withinBackendTime<T>(
  call: (attempt: number) => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call(attempt)
    } catch (error) {
      const timedOut =
        error instanceof Error && BACKEND_TIMED_OUT.test(error.message)
      if (!timedOut || attempt >= TRIES) throw error
    }
  }
}
