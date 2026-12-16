import type { LegalSection } from '@/lib/copy/legal-shared'

/** A policy's numbered sections, word for word, each with its own anchor. */
export function LegalSections({ sections }: { sections: LegalSection[] }) {
  return sections.map((section) => (
    <section
      key={section.id}
      id={section.id}
      aria-labelledby={`${section.id}-title`}
    >
      <h2 id={`${section.id}-title`}>{section.title}</h2>
      {section.paragraphs.map((paragraph, index) => (
        <p key={`${section.id}-${index}`}>{paragraph}</p>
      ))}
    </section>
  ))
}
