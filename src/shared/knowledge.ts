import type { DocumentAnchor } from './document.ts'

export interface EventMetadata {
  day: string
  inferred: boolean
  milestone: boolean
  completedAt?: string
}

// Legacy sources may identify a page without quoting text.
export interface CardSourceRef extends Omit<DocumentAnchor, 'exactQuote'> {
  documentTitle: string
  exactQuote?: string
  quote?: string
  highlightId?: string
}

export interface KnowledgeCard {
  /** Null keeps a detached PDF card with reserved tags out of the personal timeline. */
  event?: EventMetadata | null
  id: string
  title: string
  /** Markdown + LaTeX body */
  body: string
  tags: string[]
  source?: CardSourceRef
  relatedCardIds: string[]
  createdAt: string
  updatedAt: string
}

export interface StudentProfile {
  displayName: string
  stage: 'undergrad' | 'master' | 'phd' | 'other'
  major?: string
  researchInterests: string[]
  targetGoals: string[]
  updatedAt: string
}

export interface CitationJumpTarget {
  label: string
  anchor: DocumentAnchor
}
