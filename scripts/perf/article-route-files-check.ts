// On a real production build: the article route's static files can be read
// from its client-reference manifest (shell/articleRouteFiles.ts), and each
// exists in the build. Fails when the list is empty, which is what a Next.js
// upgrade that moves or reshapes the manifest gives: the warm-up on Today
// and the Shelf would then do nothing, silently.
//
//   bun run build
//   bun scripts/perf/article-route-files-check.ts

import { existsSync } from 'fs'
import { join } from 'path'
import { articleRouteFiles } from '../../shell/articleRouteFiles'

const build = join(process.cwd(), '.next')
const files = articleRouteFiles(build)
const failures: string[] = []
if (files.length === 0)
  failures.push(
    "no files read from the article route's client-reference manifest: Next.js may have moved or reshaped it"
  )
if (!files.some((file) => file.endsWith('.js')))
  failures.push('no script among them')
for (const file of files) {
  const onDisk = join(build, file.replace(/^\/_next\//, ''))
  if (!existsSync(onDisk)) failures.push(`${file}: not in the build`)
}
console.log(`article route files (${files.length}): ${files.join(', ')}`)
if (failures.length > 0) {
  console.error(`Article route files check failed:\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
console.log('Article route files check passed.')
