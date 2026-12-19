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

/**
 * Whether this call is to do its process's first work (`practice.warm`):
 * true once for each process. Taken before the work starts, so of two calls
 * in one process one does it, and a failure is not tried again.
 */
export function takeFirstWork(): boolean {
  const scope = globalThis as { __firstTipWorked?: boolean }
  if (scope.__firstTipWorked) return false
  scope.__firstTipWorked = true
  return true
}

/**
 * This server process's own mark: a random value, made once and kept on its
 * global scope. Two answers with one mark came from one process. It says
 * nothing else, and no log line holds it.
 */
export function processMark(): string {
  const scope = globalThis as { __firstTipProcess?: string }
  scope.__firstTipProcess ??= crypto.randomUUID().slice(0, 8)
  return scope.__firstTipProcess
}
