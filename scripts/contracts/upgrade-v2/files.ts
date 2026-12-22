/**
 * The files a person hands to the tool. Each must be the file itself, in a
 * folder under its real path: a link can point elsewhere between the check and
 * the use.
 */
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from 'fs'
import { dirname, resolve } from 'path'

import { Refusal } from './errors'

/** Whether the folder of `path` is there, and no part of it is a link. */
export function inRealFolder(path: string): boolean {
  const folder = dirname(resolve(path))
  try {
    return realpathSync(folder) === folder
  } catch {
    return false
  }
}

export function readInput(path: string, what: string): Buffer {
  if (!inRealFolder(path))
    throw new Refusal(
      'BAD_FILE',
      `the folder of ${what} does not exist, or a part of its path is a symbolic link`
    )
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
  return parseJson(readInput(path, what), what)
}

/** Parse exactly the bytes whose digest was checked, without reopening a path. */
export function parseJson(bytes: Buffer, what: string): unknown {
  const text = bytes.toString('utf8')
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
export function repeatsAField(text: string): boolean {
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
