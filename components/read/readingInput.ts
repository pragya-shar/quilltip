/** Record input on the article as soon as its server-rendered text can be
 * read. The lazy line controls consult the same element after they mount. */
export const READING_INPUT_SCRIPT = `
(function () {
  function remember() {
    var article = document.getElementById('read-body');
    if (article) article.qtReadingInputPath = location.pathname;
  }
  ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(function (type) {
    window.addEventListener(type, remember, {capture: true, passive: true});
  });
  window.addEventListener('pagehide', function () {
    var article = document.getElementById('read-body');
    if (article) delete article.qtReadingInputPath;
  });
})();`

/** The reader has touched the page: a scroll before that is its own. */
export function readerMoved(article: HTMLElement | null): boolean {
  const root = article as (HTMLElement & { qtReadingInputPath?: string }) | null
  return root?.qtReadingInputPath === location.pathname
}

/** How far from the top is reading on: about two lines of the text (31 px
 * each on a phone, 34 on a wide page). A finger that rests on the page while
 * it loads moves it by a few px; so near the top there is nothing to leave.
 * In px at every text size: the finger does not grow with the text. */
export const READ_ON_PX = 64

/** The reader has read on: they touched the page, and it is `READ_ON_PX` or
 * more from its top, or from where the page was put (`from`). A touch, a key
 * or a nudge is not reading on. Above its top (iOS stretches it) is its top. */
export function readerReadOn(article: HTMLElement | null, from = 0): boolean {
  const moved = Math.abs(Math.max(0, window.scrollY) - from)
  return moved >= READ_ON_PX && readerMoved(article)
}
