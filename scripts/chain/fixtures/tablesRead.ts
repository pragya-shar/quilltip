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
  return Object.keys(await readsByTable(run))
}

/** The same, with how often each table was asked. */
export async function readsByTable(
  run: () => Promise<unknown>
): Promise<Record<string, number>> {
  const host = globalThis as unknown as { Convex: Host }
  const real = host.Convex
  const reads: Record<string, number> = {}
  const add = (table: string) => {
    reads[table] = (reads[table] ?? 0) + 1
  }
  const note = (op: string, args: string) => {
    if (op === '1.0/queryStream' || op === '1.0/queryPage') {
      const { source } = (
        JSON.parse(args) as {
          query: { source: { indexName?: string; tableName?: string } }
        }
      ).query
      add((source.tableName ?? source.indexName!).split('.')[0]!)
    }
    if (op === '1.0/get')
      add((JSON.parse(args) as { id: string }).id.replace(/^\d+/, ''))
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
  return reads
}
