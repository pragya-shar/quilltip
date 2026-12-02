// Puts each earlier fault back into lib/addMoney/addedOutcome.ts in turn
// and expects the table test (scripts/add-money/added-outcome.test.ts) to
// fail for it. The file is restored after each run, also on an error.
//   node scripts/add-money/added-outcome-mutations.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const FILE = 'lib/addMoney/addedOutcome.ts'
const TEST = 'scripts/add-money/added-outcome.test.ts'

/** Each fault: its name, the text it replaces, and the faulty text. */
const FAULTS = [
  {
    name: 'a stuck "in a moment": the line promises a change, nothing waits',
    from: `      : input.signed === 'money-and-key' && news === 'pending')`,
    to: `      : false)`,
  },
  {
    name: '"not on" beside a working approval',
    from: `      line = earlierWorks ? NEW_APPROVAL_NOT_ON : QUICK_TIPS_OFF_HERE`,
    to: `      line = QUICK_TIPS_OFF_HERE`,
  },
  {
    name: '"not on yet" from a read before the deposit (the key not listed)',
    from: `  if (input.newKey === 'on' && input.device === 'no-tip') return 'off'`,
    to: `  if (input.device === 'no-tip') return 'off'`,
  },
  {
    name: 'a wait past 20 s',
    from: `  const waiting =\n    !input.late &&`,
    to: `  const waiting =`,
  },
  {
    name: '"on" without a completed read',
    from: `  if (input.device === 'not-read' || input.device === 'read-failed')\n    return 'unknown'`,
    to: `  if (input.device === 'read-failed') return 'unknown'\n  if (input.device === 'not-read') return 'on'`,
  },
  {
    name: '"Ready to tip" with no room left on the approval',
    from: `      input.room !== 'short'`,
    to: `      true`,
  },
]

const original = readFileSync(FILE, 'utf8')
let missed = 0
try {
  for (const fault of FAULTS) {
    if (original.split(fault.from).length !== 2)
      throw new Error(`The text for "${fault.name}" is not in ${FILE} once.`)
    writeFileSync(FILE, original.replace(fault.from, fault.to))
    const run = spawnSync(
      './node_modules/.bin/vitest',
      ['run', '--config', 'scripts/unit.config.mts', TEST],
      { encoding: 'utf8' }
    )
    const failed = (run.stdout.match(/^\s*×.*$/gm) ?? []).map((l) => l.trim())
    if (run.status === 0) {
      missed++
      console.log(`MISSED  ${fault.name}`)
    } else
      console.log(`caught  ${fault.name}\n        ${failed.join('\n        ')}`)
  }
} finally {
  writeFileSync(FILE, original)
}
console.log(missed ? `${missed} fault(s) missed` : 'every fault caught')
process.exit(missed ? 1 : 0)
