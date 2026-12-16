import type { api as generatedApi } from '@/convex/_generated/api'

// The function references the client passes to convex, built as
// `convex/server`'s `anyApi` builds them. Importing `anyApi` from
// `convex/server` brings that whole entry (schemas, validators, server
// helpers) into the page's first load; this builds the same references
// without it.
const functionName = Symbol.for('functionName')

function references(path: string[]): unknown {
  return new Proxy(
    {},
    {
      get(_, prop) {
        if (typeof prop === 'string') return references([...path, prop])
        if (prop === Symbol.toStringTag) return 'FunctionReference'
        if (prop !== functionName) return undefined
        if (path.length < 2)
          throw new Error(
            `API path is expected to be of the form \`api.moduleName.functionName\`. Found: \`${['api', ...path].join('.')}\``
          )
        const name = path[path.length - 1]
        const file = path.slice(0, -1).join('/')
        return name === 'default' ? file : `${file}:${name}`
      },
    }
  )
}

/** `api` from `convex/_generated/api`, without `convex/server`. */
export const api = references([]) as typeof generatedApi
