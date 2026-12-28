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

/** On the history entry's state once the page has landed on its line
 * (`components/read/landedBefore.ts`). */
export const LANDED_FIELD = 'qtLanded'

/**
 * Before paint, right after the body: the shared line's top at the reading
 * line (a third of the way down, `READING_LINE`), as the line engine places
 * a chosen line. Placed again when the fonts are in (they can reflow the
 * text above the line), unless the reader has moved (the mark
 * `READING_INPUT_SCRIPT` sets on the body). A page already scrolled is left
 * alone, and so is one that landed before (a reload, Back): the browser puts
 * the reader back where they were, often after this runs, and a move made
 * here would stop it.
 */
export const SHARED_LINE_PLACE_SCRIPT = `(function(){if(window.scrollY>0||(history.state&&history.state.${LANDED_FIELD}))return;var b=document.getElementById('read-body');function p(){var m=document.getElementById('${SHARED_LINE_ID}');if(!m||!b||b.qtReadingInputPath===location.pathname)return;var t=m.getBoundingClientRect().top-window.innerHeight/3;if(Math.abs(t)>1)window.scrollBy(0,t);}p();if(document.fonts)document.fonts.ready.then(p);})();`
