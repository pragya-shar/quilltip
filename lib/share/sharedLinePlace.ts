/**
 * The shared line drawn in the server HTML (`markSharedLine.ts`): its
 * mark's names, and the script that places it before paint. Small and free
 * of other imports, for the article view and the line engine.
 */

/** The first piece of the shared line's mark (the line can cross inline
 * elements and blocks, so it can take more than one mark). */
export const SHARED_LINE_ID = 'read-shared-line'

/** On every piece of the shared line's mark. */
export const SHARED_LINE_ATTR = 'data-shared-line'

/**
 * Before paint, right after the body: the shared line's top at the reading
 * line (a third of the way down, `READING_LINE`), as the line engine places
 * a chosen line. A page already scrolled (a reload) is left alone.
 */
export const SHARED_LINE_PLACE_SCRIPT = `(function(){var m=document.getElementById('${SHARED_LINE_ID}');if(!m||window.scrollY>0)return;var t=m.getBoundingClientRect().top-window.innerHeight/3;if(t>0)window.scrollTo(0,t);})();`
