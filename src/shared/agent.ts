import type { SelectionAction } from './annotation.ts'
import type { DocumentAnchor } from './document.ts'
import type { CardSourceRef, CitationJumpTarget, KnowledgeCard } from './knowledge.ts'

export type AgentRoleId = 'tutor' | 'researcher' | 'curator'

export interface AgentRoleSpec {
  id: AgentRoleId
  name: string
  description: string
}

export interface AgentTurnRequest {
  sessionId: string
  turnId: string
  role: AgentRoleId
  prompt: string
  action?: SelectionAction
  selection?: DocumentAnchor
  surroundingContext?: string
  documentId?: string
  currentPage?: number
}

export interface AgentCardDraft extends Pick<KnowledgeCard, 'title' | 'body' | 'tags'> {
  source?: CardSourceRef
}

/**
 * Single authorization rule shared by IPC registration, tool access, prompt context
 * and history cleanup. Conflicting document IDs are rejected (undefined) so callers
 * can never register a cascade target that differs from the document tools may read.
 */
export function hasConflictingDocumentIds(
  request: Pick<AgentTurnRequest, 'documentId' | 'selection'>,
): boolean {
  const field = request.documentId?.trim()
  const selected = request.selection?.documentId?.trim()
  return Boolean(field && selected && field !== selected)
}

export function resolveAuthorizedDocumentId(
  request: Pick<AgentTurnRequest, 'documentId' | 'selection'>,
): string | undefined {
  if (hasConflictingDocumentIds(request)) return undefined
  return request.selection?.documentId?.trim() || request.documentId?.trim() || undefined
}

export type AgentStreamEvent =
  | { type: 'turn.started'; turnId: string; role: AgentRoleId; startedAt: string }
  | { type: 'delta.thinking'; turnId: string; text: string }
  | { type: 'delta.text'; turnId: string; text: string }
  | { type: 'tool.started'; turnId: string; toolCallId: string; toolName: string; summary?: string }
  | {
      type: 'tool.completed'
      turnId: string
      toolCallId: string
      toolName: string
      ok: boolean
      summary?: string
    }
  | { type: 'citation.added'; turnId: string; citation: CitationJumpTarget }
  | { type: 'card.suggested'; turnId: string; draft: AgentCardDraft }
  | { type: 'turn.completed'; turnId: string; completedAt: string }
  | { type: 'turn.error'; turnId: string; code: string; message: string }

export interface AgentProvider {
  readonly id: string
  streamTurn(request: AgentTurnRequest, signal?: AbortSignal): AsyncIterable<AgentStreamEvent>
}
