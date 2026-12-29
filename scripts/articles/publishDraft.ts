/**
 * Publishes a draft through `write.publish` as the Publish sheet does: at
 * the draft's saved `updatedAt`, with the cover and tags the sheet shows
 * (`lib/drafts/publishExtras.ts`). A permanent copy is asked for only when a
 * test passes `permanentCopy`.
 */
import type { TestConvexForDataModel } from 'convex-test'
import { api } from '../../convex/_generated/api'
import type { DataModel, Id } from '../../convex/_generated/dataModel'
import { shownExtras } from '../../lib/drafts/publishExtras'

type Client = Pick<TestConvexForDataModel<DataModel>, 'run' | 'mutation'>

export async function publishDraft(
  client: Client,
  id: Id<'articles'>,
  options: { permanentCopy?: boolean } = {}
) {
  const draft = await client.run((ctx) => ctx.db.get(id))
  if (!draft) throw new Error('publishDraft: no article with this id')
  return client.mutation(api.write.publish, {
    id,
    baseUpdatedAt: draft.updatedAt,
    shown: shownExtras(draft),
    forAccount: draft.authorId,
    ...options,
  })
}
