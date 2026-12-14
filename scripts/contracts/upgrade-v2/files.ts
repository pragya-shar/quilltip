/**
 * The files a person hands to the tool. Each must be the file itself: a link
 * can point elsewhere between the check and the use.
 */
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'fs'

import { Refusal } from './errors'

export function readInput(path: string, what: string): Buffer {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    throw new Refusal(
      'BAD_FILE',
      (error as NodeJS.ErrnoException).code === 'ELOOP'
        ? `${what} is a symbolic link`
        : `${what} cannot be read`
    )
  }
  try {
    if (!fstatSync(fd).isFile())
      throw new Refusal('BAD_FILE', `${what} is not a file`)
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** A JSON file in which no object names a field twice. */
export function readJson(path: string, what: string): unknown {
  const text = readInput(path, what).toString('utf8')
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Refusal('BAD_FILE', `${what} is not a readable JSON file`)
  }
  if (repeatsAField(text))
    throw new Refusal('BAD_FILE', `${what} names a field twice`)
  return value
}

/** `JSON.parse` keeps the last of two fields. `text` is valid JSON. */
function repeatsAField(text: string): boolean {
  const objects: Set<string>[] = []
  const tokens = /"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g
  for (const [token, colon] of text.matchAll(tokens)) {
    if (token === '{') objects.push(new Set())
    else if (token === '}') objects.pop()
    else if (colon) {
      const name = JSON.parse(token.slice(0, -colon.length)) as string
      const fields = objects.at(-1)!
      if (fields.has(name)) return true
      fields.add(name)
    }
  }
  return false
}
