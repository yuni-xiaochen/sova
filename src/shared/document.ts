export type DocumentKind = 'pdf' | 'markdown' | 'epub' | 'slides'

export interface CourseSpace {
  id: string
  name: string
  category: 'course' | 'research' | 'exam' | 'interest' | 'career'
  semester?: string
  createdAt: string
  updatedAt: string
}

export interface StudyDocument {
  id: string
  spaceId: string
  title: string
  kind: DocumentKind
  /** Normalized local file path (desktop) or vault-relative key */
  filePath: string
  contentHash: string
  pageCount: number
  lastReadPage: number
  tags: string[]
  createdAt: string
  updatedAt: string
}

export interface NormalizedRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Dual-anchor locator so PDF highlights remain resilient across minor text-layer variations.
 */
export interface DocumentAnchor {
  documentId: string
  page: number
  exactQuote: string
  prefix?: string
  suffix?: string
  startOffset?: number
  endOffset?: number
  rects?: NormalizedRect[]
}
