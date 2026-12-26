import {
  AlertCircle, ArrowUpRight, BookOpen, Brain, Check, ChevronDown, Compass,
  Lightbulb, ListTree, Loader2, Sigma, Sparkles, Trash2, X,
} from 'lucide-react'
import { memo, useCallback, useEffect, useRef } from 'react'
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
import { LazyMarkdownContent } from './LazyMarkdownContent.tsx'
import {
  acquireAgentStreamSubscription,
  type AgentMessage,
  type AgentToolItem,
  EMPTY_SESSION,
  useAgentStore,
} from './store.ts'
import { useVirtualRows } from './useVirtualRows.ts'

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

const PAGE_PROMPTS = [
  [BookOpen, '我该如何阅读这一页？'],
  [ListTree, '帮我总结本页的核心概念'],
  [Sigma, '推导本页的关键公式'],
] as const

const GENERAL_PROMPTS = [
  [BookOpen, '如何快速读懂一篇论文？'],
  [Compass, '怎么准备第一份实习简历？'],
  [Lightbulb, '如何安排考证和课程复习？'],
] as const

const TOOL_LABELS: Record<string, string> = {
  read_document_context: '读取原文上下文',
  create_knowledge_card: '整理知识卡片草稿',
  search_cards: '检索知识卡片',
}

const ROW_GAP = 14

// Deferred unmount cleanup shared across mounts so React StrictMode's replay
// (cleanup immediately followed by mount) never cancels pending selection turns.
let panelMountCount = 0
let unmountCancelTimer: ReturnType<typeof setTimeout> | undefined

function clearPendingUnmountCancel() {
  if (unmountCancelTimer === undefined) return
  clearTimeout(unmountCancelTimer)
  unmountCancelTimer = undefined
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
      ) : tool.state === 'cancelled' ? (
        <X />
      ) : (
        <AlertCircle />
      )}
      <span>{label}</span>
      {tool.summary && <span className="agent-tool-summary">{tool.summary}</span>}
    </span>
  )
}

const MessageView = memo(function MessageView({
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
          <Owl avatar />
          <span>{roleName(message.roleId)}</span>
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
          <LazyMarkdownContent text={message.text} streaming={streaming} />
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
})

const MessageRow = memo(function MessageRow({
  message,
  onSaveCard,
  onMeasure,
}: {
  message: AgentMessage
  onSaveCard: (messageId: string, cardId: string) => void
  onMeasure: (id: string, height: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const report = () => {
      const rect = element.getBoundingClientRect()
      if (rect.height > 0) onMeasure(message.id, rect.height)
    }
    report()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height + ROW_GAP
      onMeasure(message.id, height)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [message.id, onMeasure])
  return (
    <div
      ref={ref}
      className="agent-row"
      data-role={message.role}
      data-row-id={message.id}
      style={{ paddingBottom: ROW_GAP }}
    >
      <MessageView message={message} onSaveCard={onSaveCard} />
    </div>
  )
})

export function AgentChatPanel({ global = false }: { global?: boolean }) {
  const doc = useShell((s) => global ? undefined : selectedDocument(s))
  const livePage = useShell((state) => state.livePage)
  const documentId = doc?.id
  const currentPage =
    documentId && livePage?.documentId === documentId ? livePage.page : doc?.lastReadPage
  const sessionKey = documentId ?? 'global'
  const drafts = useRef(new Map<string, string>())
  const session = useAgentStore((state) => state.sessions[sessionKey] ?? EMPTY_SESSION)
  const provider = useAgentStore((state) => state.provider)
  const pendingSelection = useShell((state) => state.pendingSelectionAction)
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  const virtual = useVirtualRows(session.messages)

  // Subscription cleanup only releases the shared reference; StrictMode replays cannot
  // cancel active turns or duplicate delta handling across multiple mounted panels.
  useEffect(() => {
    const release = acquireAgentStreamSubscription()
    void useAgentStore.getState().loadProvider()
    return () => {
      release()
    }
  }, [])

  // Deferred unmount cleanup avoids cancelling the pending selection turn during
  // React StrictMode's mount -> cleanup -> mount replay while still cancelling on unmount.
  useEffect(() => {
    panelMountCount++
    clearPendingUnmountCancel()
    return () => {
      panelMountCount = Math.max(0, panelMountCount - 1)
      if (panelMountCount > 0) return
      unmountCancelTimer = setTimeout(() => {
        unmountCancelTimer = undefined
        if (panelMountCount === 0) void useAgentStore.getState().cancelAll()
      }, 0)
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
    const container = virtual.containerRef.current
    if (!container) return
    container.scrollTop = container.scrollHeight
  }, [session.messages, session.running, virtual.virtualized, virtual.containerRef])

  const messageCount = session.messages.length
  const prompts = doc ? PAGE_PROMPTS : GENERAL_PROMPTS

  const saveCard = useCallback(
    (messageId: string, cardId: string) => {
      void useAgentStore.getState().saveCard(sessionKey, messageId, cardId)
    },
    [sessionKey],
  )

  function sendPrompt(prompt: string) {
    void useAgentStore.getState().startTurn({
      sessionKey,
      prompt,
      ...(documentId ? { documentId } : {}),
      ...(doc?.title ? { documentTitle: doc.title } : {}),
      ...(currentPage ? { currentPage } : {}),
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
              title={role.hint}
              onClick={() => useAgentStore.getState().setRole(sessionKey, role.id)}
            >
              {role.name}
            </button>
          ))}
        </div>
        {(messageCount > 0 || session.running) && (
          <Button
            type="button"
            className="icon-button p-0"
            aria-label="清空会话"
            title="清空会话"
            onClick={() => void useAgentStore.getState().clearSession(sessionKey)}
          >
            <Trash2 />
          </Button>
        )}
      </header>

      {session.notice && <p role="alert">{session.notice}</p>}

      <div className="agent-messages" ref={virtual.containerRef} aria-live="polite">
        {messageCount === 0 && !session.running ? (
          <div className="agent-empty">
            <h2><Sparkles />{doc ? '一起读懂这一页' : '今天想学点什么？'}</h2>
            <p>
              {doc ? '选中原文提问，或从下面的问题开始。' : '聊聊课程、研究或实习计划。'}
            </p>
            <div className="agent-suggestions">
              {prompts.map(([Icon, prompt]) => (
                <Button
                  key={prompt}
                  type="button"
                  className="agent-suggestion"
                  onClick={() => sendPrompt(prompt)}
                >
                  <Icon />
                  <span>{prompt}</span>
                  <ArrowUpRight />
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <div className="agent-list">
            {virtual.virtualized && virtual.topSpacer > 0 && (
              <div
                className="agent-virtual-spacer"
                aria-hidden="true"
                style={{ height: virtual.topSpacer }}
              />
            )}
            {virtual.windowItems.map(({ item }) => (
              <MessageRow
                key={item.id}
                message={item}
                onSaveCard={saveCard}
                onMeasure={virtual.measureRow}
              />
            ))}
            {virtual.virtualized && virtual.bottomSpacer > 0 && (
              <div
                className="agent-virtual-spacer"
                aria-hidden="true"
                style={{ height: virtual.bottomSpacer }}
              />
            )}
          </div>
        )}
        {session.running && (
          <div className="agent-running text-caption text-muted" aria-live="polite">
            <span className="agent-running-dot" aria-hidden="true" />
            正在生成，可随时停止
          </div>
        )}
      </div>

      <AgentComposer
        key={sessionKey}
        initialValue={drafts.current.get(sessionKey)}
        onDraft={(value) => {
          if (value) drafts.current.set(sessionKey, value)
          else drafts.current.delete(sessionKey)
        }}
        running={session.running}
        onSend={sendPrompt}
        onStop={() => void useAgentStore.getState().cancelTurn(sessionKey)}
      >
        <Button
          type="button"
          className="agent-provider"
          title={`${provider.name} · 打开模型设置`}
          onClick={() => setSettingsOpen(true)}
        >
          <span className="agent-provider-dot" aria-hidden="true" data-running={session.running} />
          <span className="truncate">{provider.name}</span>
          <ChevronDown />
        </Button>
      </AgentComposer>
    </section>
  )
}
