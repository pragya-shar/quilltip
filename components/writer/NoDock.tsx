import type { Id } from '@/convex/_generated/dataModel'
import { WriterDock } from './WriterDock'

/**
 * In the dock's place on a page with no article to tip: only what a sign-in
 * left for one that was pressed here. It asks for nothing without that.
 */
export function NoDock({ userId }: { userId: Id<'users'> }) {
  return <WriterDock userId={userId} article={null} />
}
