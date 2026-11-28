// A published article's address in the write fixture: the title, so a
// test can see where Publish landed. The article view itself is another
// suite's.
export function FixtureArticle({ path }: { path: string }) {
  return (
    <article className="qt-page" data-fixture-article={path}>
      <h1>Published at {path}</h1>
    </article>
  )
}
