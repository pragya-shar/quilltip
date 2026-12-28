type Host = {
  syscall: (op: string, args: string) => string
  asyncSyscall: (op: string, args: string) => Promise<string>
}

/**
 * The tables a question read, by a list, a page of one or an ID: a change of a row in one
 * may ask it again. Under convex-test, whose IDs end in the table's name.
 */
export async function tablesRead(
  run: () => Promise<unknown>
): Promise<string[]> {
  const host = globalThis as unknown as { Convex: Host }
  const real = host.Convex
  const tables = new Set<string>()
  const note = (op: string, args: string) => {
    if (op === '1.0/queryStream' || op === '1.0/queryPage') {
      const { source } = (
        JSON.parse(args) as {
          query: { source: { indexName?: string; tableName?: string } }
        }
      ).query
      tables.add((source.tableName ?? source.indexName!).split('.')[0]!)
    }
    if (op === '1.0/get')
      tables.add((JSON.parse(args) as { id: string }).id.replace(/^\d+/, ''))
  }
  host.Convex = new Proxy(real, {
    get(target, name) {
      const value = Reflect.get(target, name) as unknown
      if (name !== 'syscall' && name !== 'asyncSyscall') return value
      return (op: string, args: string) => {
        note(op, args)
        return (value as (o: string, a: string) => unknown)(op, args)
      }
    },
  })
  try {
    await run()
  } finally {
    host.Convex = real
  }
  return [...tables]
}
