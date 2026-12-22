import type { ConvexCli } from '../chain/backfill-events'

/**
 * Calls one Convex module's internal functions for an operator script. The
 * CLI's own words can hold the arguments, so an error names the function and
 * nothing else.
 */
export function convexCaller(
  module: string,
  convex: ConvexCli,
  target: Parameters<ConvexCli>[1]
) {
  return <Result>(name: string, args: object): Result => {
    const answer = convex(
      ['run', `${module}:${name}`, JSON.stringify(args)],
      target
    )
    if (answer.status !== 0)
      throw new Error(
        `${module}:${name} failed (exit ${answer.status}). Nothing after it ran; the script can run again.`
      )
    try {
      return JSON.parse(answer.stdout) as Result
    } catch {
      throw new Error(`${module}:${name} gave no readable answer.`)
    }
  }
}
