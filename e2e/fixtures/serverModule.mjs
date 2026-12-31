/* global Bun */
// What a fixture server renders with: a bundle for the server, loaded from
// memory. It is never written to disk. A start that wrote it into a folder
// left the folder behind each time, and two starts that shared one folder
// could load each other's half-written code.

/** Builds `options` (`Bun.build`) and gives what its entry exports. */
export async function serverModule(options) {
  const built = await Bun.build({ ...options, target: 'bun' })
  if (!built.success) throw new AggregateError(built.logs)
  const entry = built.outputs.find((output) => output.kind === 'entry-point')
  const url = URL.createObjectURL(entry)
  try {
    return await import(url)
  } finally {
    URL.revokeObjectURL(url)
  }
}
