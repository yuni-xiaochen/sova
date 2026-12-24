import type { DocumentAnchor } from './document.ts'

export type HighlightColor = 'yellow' | 'indigo' | 'green' | 'rose'

export type SelectionAction =
  | 'explain'
  | 'derive-formula'
  | 'example'
  | 'save-card'
  | 'add-vocab'

export interface Highlight {
  id: string
  anchor: DocumentAnchor
  color: HighlightColor
  note?: string
  linkedCardId?: string
  createdAt: string
  updatedAt: string
}
