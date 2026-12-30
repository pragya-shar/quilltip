import type { LegalSection } from '@/lib/copy/legal-shared'

/**
 * A policy's numbered sections, word for word, each with its own anchor.
 *
 * The page sends each section twice, as HTML and as the server component's
 * payload, and the privacy page stands close to its limit of server HTML
 * (scripts/perf/routes/resources.ts). So keys are the place in the list, which
 * never changes on a page, and a heading's id is short: only its own section
 * names it. The anchor that links use is the section's.
 */
export function LegalSections({ sections }: { sections: LegalSection[] }) {
  return sections.map((section, place) => (
    <section key={place} id={section.id} aria-labelledby={`t${place}`}>
      <h2 id={`t${place}`}>{section.title}</h2>
      {section.paragraphs.map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
    </section>
  ))
}
