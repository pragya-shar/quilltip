/**
 * Whether a call is the first of the first tip's Node actions (a warm-up,
 * a gift ask, a scheduled deploy) that this server process runs: true only
 * for the first such call, and only while the process is under ten seconds
 * old, so a process that another action started earlier is not counted as
 * new. The count is kept on the process's global scope, which every module
 * of it shares. Node runtime only.
 */
const PROCESS_NEW_S = 10

export function freshProcess(): boolean {
  const scope = globalThis as { __firstTipCalls?: number }
  const calls = scope.__firstTipCalls ?? 0
  scope.__firstTipCalls = calls + 1
  // A runtime with no process clock (the test backend) says false.
  const uptime =
    typeof process !== 'undefined' && typeof process.uptime === 'function'
      ? process.uptime()
      : Infinity
  return calls === 0 && uptime < PROCESS_NEW_S
}
