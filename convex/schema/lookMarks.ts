import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/** The sign of life of the minute's look (`convex/lib/lookMark.ts`). */
export const lookMarkTables = {
  /** One row, about the timed jobs only. Nothing in it is about a person. */
  lookMarks: defineTable({
    /** When the look last ran to its end (ms), about every five minutes. */
    lookedAt: v.number(),
    /** The jobs whose first question fails, each with its first failure (ms). */
    failing: v.array(v.object({ job: v.string(), since: v.number() })),
  }),
}
