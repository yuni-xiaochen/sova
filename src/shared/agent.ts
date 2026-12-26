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
