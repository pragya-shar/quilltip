import { lazyPart } from '@/system/lazyPart'
import { loadLineActs } from './lineActsLoader'

/**
 * A chosen line's Keep and Share, with Keep's mutations (`LineActs`), kept
 * out of the first load of the article page and the writer page. The
 * article asks for it once the page is idle and at the first sign of a
 * line being chosen; the bar draws it with the line, in a row whose room
 * is kept while the code is on its way. The writer page (no lines) never
 * loads it.
 */
export const LineActsPart = lazyPart(loadLineActs)
