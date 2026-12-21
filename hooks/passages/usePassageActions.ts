'use client'

import { useMemo } from 'react'
import { useMutation } from 'convex/react'
import { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'
import { showToast } from '@/system/toast'
import type { Passage } from '@/hooks/read/passageOffsets'

/** Keep and its undo, as the reader's Keep toggle calls them. */
export type PassageActions = ReturnType<typeof usePassageActions>

/**
 * The reader's Keep toggle. Set up the mutations when the reader opens
 * the article, and load the action logic when they use the toggle.
 */
export function usePassageActions({ quiet = false }: { quiet?: boolean } = {}) {
  const create = useMutation(api.highlights.createHighlight)
  const remove = useMutation(api.highlights.deleteHighlight)
  const restore = useMutation(api.highlights.restoreHighlight)
  const appreciate = useMutation(api.highlights.setPassageAppreciation)
  const update = useMutation(api.highlights.updateHighlight)
  return useMemo(() => {
    const actions = () =>
      import('./passageActions').then(
        ({ passageActions }) =>
          passageActions<Id<'highlights'>>(
            {
              create: (args) =>
                create({
                  ...args,
                  articleId: args.articleId as Id<'articles'>,
                }),
              remove,
              restore,
              appreciate,
              update,
            },
            showToast,
            { quiet }
          ),
        () => {
          showToast({ title: 'That did not save. Try again.', tone: 'failure' })
          return null
        }
      )
    return {
      keep: async (articleId: string, passage: Passage) =>
        (await actions())?.keep(articleId, passage) ?? null,
      remove: async (id: Id<'highlights'>) =>
        (await actions())?.remove(id) ?? false,
    }
  }, [create, remove, restore, appreciate, update, quiet])
}
