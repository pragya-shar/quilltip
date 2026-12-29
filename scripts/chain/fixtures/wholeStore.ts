import type { convexTest } from 'convex-test'
import type { TableNames } from '../../../convex/_generated/dataModel'
import schema from '../../../convex/schema'

type Backend = ReturnType<typeof convexTest>

/**
 * Every row of every table and every scheduled job, as they stand: what a
 * refused call must leave exactly as it found it. Read from the schema, so a
 * table added later is counted with no change here.
 */
export const wholeStore = (t: Backend) =>
  t.run(async (ctx) => {
    const rows: Record<string, unknown[]> = {}
    for (const table of Object.keys(schema.tables) as TableNames[]) {
      const found = await ctx.db.query(table).collect()
      if (found.length) rows[table] = found
    }
    return {
      rows,
      jobs: await ctx.db.system.query('_scheduled_functions').collect(),
    }
  })

/** What a call can say of the account it is for that is not the caller. */
export const notTheCaller = (other: string) =>
  [
    ['no name, as a page opened before the rule', undefined],
    ['an empty name', ''],
    ['another reader', other],
  ] as const
