/**
 * The backend's modules, each loaded once. Vitest answers every `import()` of
 * a glob, also of a module it has loaded already, with a round trip to its
 * main process. A test that moves a fake clock does not wait for that trip, so
 * on a busy machine the clock moves on while a call still waits for its
 * module. And two calls that load a mocked module at the same time would give
 * the second one the module without its mock.
 *
 * Load them all before the fake clock starts (`loadAll`).
 */
export function loadOnce(
  loaders: Record<string, () => Promise<unknown>>
): Record<string, () => Promise<unknown>> {
  return Object.fromEntries(
    Object.entries(loaders).map(([path, load]) => {
      let loaded: Promise<unknown> | undefined
      return [path, () => (loaded ??= load())]
    })
  )
}

export async function loadAll(modules: ReturnType<typeof loadOnce>) {
  for (const [path, load] of Object.entries(modules))
    if (!path.includes('.test.')) await load().catch(() => {})
}
