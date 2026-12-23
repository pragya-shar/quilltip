/**
 * The Convex CLI, with its last argument taken from the input instead of the
 * command line: Linux allows one argument 128 KiB, and a picture is larger.
 *
 *   node scripts/lib/convex-from-input.mjs run module:function < arguments.json
 */
import { readFileSync } from 'node:fs'

process.argv.push(readFileSync(0, 'utf8'))
await import('../../node_modules/convex/bin/main.js')
