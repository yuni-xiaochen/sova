import { AlertCircle, Brain, Check, ChevronDown, Loader2, Trash2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type {
  AgentRoleId,
  CitationJumpTarget,
  DocumentAnchor,
  SelectionAction,
} from '../../../../shared/index.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Owl } from '../../components/ui/Owl.tsx'
import { selectedDocument, useShell } from '../shell/store.ts'
import { AgentComposer } from './AgentComposer.tsx'
import { CardDraftCard } from './CardDraftCard.tsx'
import { MarkdownContent } from './MarkdownContent.tsx'
import {
  type AgentMessage,
  type AgentToolItem,
  EMPTY_SESSION,
  useAgentStore,
} from './store.ts'

const ROLES: { id: AgentRoleId; name: string; hint: string }[] = [
  { id: 'tutor', name: '伴读助教', hint: '概念拆解与公式推导' },
  { id: 'researcher', name: '科研助手', hint: '研究方法、证据与延伸方向' },
  { id: 'curator', name: '知识整理员', hint: '提炼要点并整理知识卡片' },
]

const ACTION_PROMPTS: Record<SelectionAction, string> = {
  explain: '大白话解释',
  'derive-formula': '推导公式',
  example: '举例子',
  'save-card': '收入知识卡片',
  'add-vocab': '加入生词本',
}

const SUGGESTIONS = ['我该如何阅读这一页？', '帮我总结本页的核心概念', '推导本页的关键公式']

const TOOL_LABELS: Record<string, string> = {
  read_document_context: '读取原文上下文',
  create_knowledge_card: '整理知识卡片草稿',
  search_cards: '检索知识卡片',
}

function roleName(role: AgentRoleId) {
  return ROLES.find((item) => item.id === role)?.name ?? role
}

function CitationChip({
  target,
  highlightId,
  rects,
}: {
  target: CitationJumpTarget
  highlightId?: string
  rects?: DocumentAnchor['rects']
}) {
  const jump = useShell((state) => state.jumpToAnchor)
  return (
    <Button
      type="button"
      className="badge text-accent tabular-nums agent-citation"
      title={target.label}
      onClick={() => void jump(target, highlightId, rects)}
    >
      P.{target.anchor.page}
    </Button>
  )
}

function ToolPill({ tool }: { tool: AgentToolItem }) {
  const label = TOOL_LABELS[tool.toolName] ?? tool.toolName
  return (
    <span className="agent-tool" data-state={tool.state} title={tool.summary ?? tool.toolName}>
      {tool.state === 'running' ? (
        <Loader2 className="spin" />
      ) : tool.state === 'done' ? (
        <Check />
      ) : (
        <AlertCircle />
      )}
      <span>{label}</span>
      {tool.summary && <span className="agent-tool-summary">{tool.summary}</span>}
    </span>
  )
}

function MessageView({
  message,
  onSaveCard,
}: {
  message: AgentMessage
  onSaveCard: (messageId: string, cardId: string) => void
}) {
  if (message.role === 'user') {
    return (
      <article className="agent-message agent-message-user">
        {message.context && (
          <div className="agent-context">
            <div className="agent-context-meta text-caption text-muted">
              <span className="truncate">{message.context.documentTitle}</span>
              <CitationChip
                target={{
                  label: `${message.context.documentTitle} P.${message.context.anchor.page}`,
                  anchor: message.context.anchor,
                }}
                highlightId={message.context.highlightId}
                rects={message.context.anchor.rects}
              />
            </div>
            <blockquote>{message.context.anchor.exactQuote}</blockquote>
          </div>
        )}
        <p className="agent-bubble">{message.text}</p>
      </article>
    )
  }
  const streaming = Boolean(message.pending)
  return (
    <article className="agent-message agent-message-assistant" data-role={message.roleId}>
      {message.roleId && (
        <div className="agent-message-meta">
          <span className="badge">{roleName(message.roleId)}</span>
        </div>
      )}
      {message.thinking && (
        <details className="agent-thinking">
          <summary>
            <Brain />
            <span>思考过程</span>
          </summary>
          <p>{message.thinking}</p>
        </details>
      )}
      {message.tools.length > 0 && (
        <div className="agent-tools" aria-label="工具执行">
          {message.tools.map((tool) => (
            <ToolPill key={tool.toolCallId} tool={tool} />
          ))}
        </div>
      )}
      {message.text && (
        <div className="agent-answer">
          <MarkdownContent text={message.text} streaming={streaming} />
        </div>
      )}
      {streaming && !message.text && !message.thinking && (
        <div className="skeleton" aria-label="正在生成" />
      )}
      {streaming && !message.text && message.thinking && (
        <p className="text-caption text-muted">正在结合原文思考…</p>
      )}
      {message.citations.length > 0 && (
        <div className="agent-citations">
          {message.citations.map((citation, index) => (
            <CitationChip
              key={`${citation.anchor.documentId}:${citation.anchor.page}:${index}`}
              target={citation}
            />
          ))}
        </div>
      )}
      {message.cards.map((card) => (
        <CardDraftCard
          key={card.id}
          draft={card.draft}
          status={card.status}
          onSave={() => onSaveCard(message.id, card.id)}
        />
      ))}
      {message.error && <p role="alert">{message.error}</p>}
      {message.cancelled && <p className="agent-cancelled text-caption text-muted">已停止生成</p>}
    </article>
  )
}

export function AgentChatPanel() {
  const doc = useShell(selectedDocument)
  const documentId = doc?.id
  const sessionKey = documentId ?? 'global'
  const session = useAgentStore((state) => state.sessions[sessionKey] ?? EMPTY_SESSION)
  const provider = useAgentStore((state) => state.provider)
  const pendingSelection = useShell((state) => state.pendingSelectionAction)
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const off = window.sova.on('agent.streamEvent', (payload) => {
      useAgentStore.getState().handleStreamEvent(payload)
    })
    void useAgentStore.getState().loadProvider()
    return () => {
      off()
      void useAgentStore.getState().cancelAll()
    }
  }, [])

  useEffect(() => {
    if (!pendingSelection || pendingSelection.action === 'save-card') return
    const state = useShell.getState()
    if (state.pendingSelectionAction?.id !== pendingSelection.id) return
    state.clearPendingSelectionAction(pendingSelection.id)
    const targetKey = pendingSelection.anchor.documentId || sessionKey
    void useAgentStore.getState().startTurn({
      sessionKey: targetKey,
      prompt: ACTION_PROMPTS[pendingSelection.action],
      action: pendingSelection.action,
      selection: pendingSelection.anchor,
      surroundingContext: pendingSelection.surroundingContext,
      documentTitle: pendingSelection.documentTitle,
      highlightId: pendingSelection.highlightId,
      documentId: pendingSelection.anchor.documentId,
      currentPage: pendingSelection.anchor.page,
    })
  }, [pendingSelection, sessionKey])

  useEffect(() => {
    const container = scrollRef.current
    if (container) container.scrollTop = container.scrollHeight
  }, [session.messages, session.running])

  const messageCount = session.messages.length

  function sendPrompt(prompt: string) {
    void useAgentStore.getState().startTurn({
      sessionKey,
      prompt,
      ...(documentId ? { documentId } : {}),
      ...(doc?.title ? { documentTitle: doc.title } : {}),
      ...(doc?.lastReadPage ? { currentPage: doc.lastReadPage } : {}),
    })
  }

  return (
    <section className="agent-panel" aria-label="智能体对话">
      <header className="agent-header">
        <div className="agent-roles" role="group" aria-label="智能体角色">
          {ROLES.map((role) => (
            <button
              key={role.id}
              type="button"
              className="control agent-role"
              aria-pressed={session.role === role.id}
              title={`${role.id} · ${role.hint}`}
              onClick={() => useAgentStore.getState().setRole(sessionKey, role.id)}
            >
              {role.name}
            </button>
          ))}
        </div>
        <div className="agent-header-actions">
          <Button
            type="button"
            className="agent-provider"
            title="打开模型设置"
            onClick={() => setSettingsOpen(true)}
          >
            <span className="agent-provider-dot" aria-hidden="true" data-running={session.running} />
            <span className="truncate">{provider.name}</span>
            <ChevronDown />
          </Button>
          <Button
            type="button"
            className="icon-button p-0"
            aria-label="清空会话"
            title="清空会话"
            disabled={messageCount === 0 && !session.running}
            onClick={() => void useAgentStore.getState().clearSession(sessionKey)}
          >
            <Trash2 />
          </Button>
        </div>
      </header>

      {session.notice && <p role="alert">{session.notice}</p>}

      <div className="agent-messages" ref={scrollRef} aria-live="polite">
        {messageCount === 0 && !session.running ? (
          <div className="agent-empty">
            <Owl />
            <p className="text-secondary">
              选择角色后直接提问，或点击下面的快捷问题开始伴读。
            </p>
            <div className="agent-suggestions">
              {SUGGESTIONS.map((prompt) => (
                <Button
                  key={prompt}
                  type="button"
                  className="demo agent-suggestion"
                  onClick={() => sendPrompt(prompt)}
                >
                  {prompt}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          session.messages.map((message) => (
            <MessageView
              key={message.id}
              message={message}
              onSaveCard={(messageId, cardId) =>
                void useAgentStore.getState().saveCard(sessionKey, messageId, cardId)
              }
            />
          ))
        )}
        {session.running && (
          <div className="agent-running text-caption text-muted" aria-live="polite">
            <span className="agent-running-dot" aria-hidden="true" />
            正在生成，可随时停止
          </div>
        )}
      </div>

      <AgentComposer
        running={session.running}
        onSend={sendPrompt}
        onStop={() => void useAgentStore.getState().cancelTurn(sessionKey)}
      />
    </section>
  )
}
