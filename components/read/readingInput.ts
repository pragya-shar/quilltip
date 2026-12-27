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

export function readerMoved(article: HTMLElement | null): boolean {
  const root = article as (HTMLElement & { qtReadingInputPath?: string }) | null
  return root?.qtReadingInputPath === location.pathname
}

/** The reader has read on: they touched the page, and it is no longer at its
 * top. A touch or a key alone is not reading on. */
export function readerReadOn(article: HTMLElement | null): boolean {
  return window.scrollY > 0 && readerMoved(article)
}
