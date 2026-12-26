import { create } from 'zustand'
import type {
  AgentCardDraft,
  AgentRoleId,
  AgentStreamEvent,
  AgentTurnRequest,
  AppSettings,
  CitationJumpTarget,
  DocumentAnchor,
  ModelProviderPresetId,
  SelectionAction,
} from '../../../../shared/index.ts'
import { useShell } from '../shell/store.ts'

export interface ProviderSummary {
  id: ModelProviderPresetId
  label: string
  model: string
  name: string
  hasApiKey: boolean
  loaded: boolean
}

export interface AgentToolItem {
  toolCallId: string
  toolName: string
  summary?: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
}

export interface AgentCardItem {
  id: string
  draft: AgentCardDraft
  status: 'idle' | 'saving' | 'saved' | 'error'
  cardId?: string
}

export interface AgentMessageContext {
  documentTitle: string
  anchor: DocumentAnchor
  surroundingContext?: string
  highlightId?: string
}

export interface AgentMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  thinking: string
  createdAt: string
  roleId?: AgentRoleId
  pending?: boolean
  cancelled?: boolean
  error?: string
  context?: AgentMessageContext
  citations: CitationJumpTarget[]
  tools: AgentToolItem[]
  cards: AgentCardItem[]
}

export interface ActiveTurn {
  sessionId: string
  turnId: string
  assistantMessageId: string
}

export interface AgentSession {
  key: string
  sessionId: string
  generation: number
  role: AgentRoleId
  messages: AgentMessage[]
  running: boolean
  activeTurn?: ActiveTurn
  notice?: string
}

export interface StartTurnInput {
  sessionKey: string
  prompt: string
  role?: AgentRoleId
  action?: SelectionAction
  selection?: DocumentAnchor
  surroundingContext?: string
  documentId?: string
  documentTitle?: string
  currentPage?: number
  highlightId?: string
}

interface AgentState {
  sessions: Record<string, AgentSession>
  provider: ProviderSummary
  loadProvider: () => Promise<void>
  setRole: (sessionKey: string, role: AgentRoleId) => void
  startTurn: (input: StartTurnInput) => Promise<void>
  cancelTurn: (sessionKey: string, options?: { settleOnFailure?: boolean }) => Promise<void>
  cancelAll: () => Promise<void>
  clearSession: (sessionKey: string) => Promise<void>
  saveCard: (sessionKey: string, messageId: string, cardId: string) => Promise<void>
  handleStreamEvent: (payload: { sessionId: string; event: AgentStreamEvent }) => void
}

export const PROVIDER_FALLBACKS: Record<ModelProviderPresetId, { label: string; model: string }> = {
  'fake-agent': { label: '本地演示', model: '' },
  deepseek: { label: 'DeepSeek', model: 'deepseek-chat' },
  'openai-compatible': { label: 'OpenAI 兼容', model: 'gpt-4o-mini' },
}

const DEFAULT_PROVIDER: ProviderSummary = {
  id: 'fake-agent',
  label: '本地演示',
  model: '',
  name: '本地演示',
  hasApiKey: false,
  loaded: false,
}

export const EMPTY_SESSION: AgentSession = {
  key: '',
  sessionId: '',
  generation: 0,
  role: 'tutor',
  messages: [],
  running: false,
}

function createSession(key: string): AgentSession {
  return {
    key,
    // Every new conversation (document-bound or global) gets a fresh non-reusable UUID.
    sessionId: crypto.randomUUID(),
    generation: 0,
    role: 'tutor',
    messages: [],
    running: false,
  }
}

export function describeProvider(settings: AppSettings): ProviderSummary {
  const id = settings.activeProvider
  const fallback = PROVIDER_FALLBACKS[id] ?? PROVIDER_FALLBACKS['fake-agent']
  const config = settings.providers?.[id]
  const label = config?.label?.trim() || fallback.label
  const model = config?.model?.trim() || fallback.model
  const name = id === 'fake-agent' ? label : model ? `${label} · ${model}` : label
  return {
    id,
    label,
    model,
    name,
    hasApiKey: config?.hasApiKey === true,
    loaded: true,
  }
}

interface PendingDelta {
  sessionKey: string
  messageId: string
  text: string
  thinking: string
}

const pendingDeltas = new Map<string, PendingDelta>()
let rafId: number | undefined
let rafMode: 'raf' | 'timeout' | undefined

function scheduleFlush() {
  const run = () => {
    rafId = undefined
    flushPendingDeltas()
  }
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    rafMode = 'raf'
    rafId = window.requestAnimationFrame(run)
  } else {
    rafMode = 'timeout'
    rafId = setTimeout(run, 16) as unknown as number
  }
}

function cancelScheduled(id: number) {
  if (rafMode === 'raf' && typeof window !== 'undefined' && window.cancelAnimationFrame) {
    window.cancelAnimationFrame(id)
  } else {
    clearTimeout(id)
  }
  rafMode = undefined
}

function applyDeltaToMessage(message: AgentMessage, entry: PendingDelta): AgentMessage {
  return {
    ...message,
    text: message.text + entry.text,
    thinking: message.thinking + entry.thinking,
  }
}

/** Commits all buffered streaming deltas immediately (used before terminal events and in tests). */
export function flushPendingDeltas() {
  if (rafId !== undefined) {
    cancelScheduled(rafId)
    rafId = undefined
  }
  if (pendingDeltas.size === 0) return
  const entries = [...pendingDeltas.values()]
  pendingDeltas.clear()
  useAgentStore.setState((state) => {
    const sessions = { ...state.sessions }
    for (const entry of entries) {
      const session = sessions[entry.sessionKey]
      if (!session) continue
      sessions[entry.sessionKey] = {
        ...session,
        messages: session.messages.map((message) =>
          message.id === entry.messageId ? applyDeltaToMessage(message, entry) : message,
        ),
      }
    }
    return { sessions }
  })
}

export function queueDelta(sessionKey: string, messageId: string, kind: 'text' | 'thinking', chunk: string) {
  const key = `${sessionKey}\u0000${messageId}`
  const entry = pendingDeltas.get(key) ?? { sessionKey, messageId, text: '', thinking: '' }
  if (kind === 'text') entry.text += chunk
  else entry.thinking += chunk
  pendingDeltas.set(key, entry)
  if (rafId === undefined) scheduleFlush()
}

function updateMessage(
  session: AgentSession,
  messageId: string,
  update: (message: AgentMessage) => AgentMessage,
): AgentSession {
  return {
    ...session,
    messages: session.messages.map((message) =>
      message.id === messageId ? update(message) : message,
    ),
  }
}

function updateCard(
  session: AgentSession,
  messageId: string,
  cardId: string,
  update: (card: AgentCardItem) => AgentCardItem,
): AgentSession {
  return updateMessage(session, messageId, (message) => ({
    ...message,
    cards: message.cards.map((card) => (card.id === cardId ? update(card) : card)),
  }))
}

function settleTools(message: AgentMessage, state: AgentToolItem['state']): AgentMessage {
  if (!message.tools.some((tool) => tool.state === 'running')) return message
  return {
    ...message,
    tools: message.tools.map((tool) => (tool.state === 'running' ? { ...tool, state } : tool)),
  }
}

function findActiveSession(state: AgentState, sessionId: string, turnId: string) {
  for (const session of Object.values(state.sessions)) {
    if (session.activeTurn?.sessionId === sessionId && session.activeTurn.turnId === turnId) {
      return { session, turn: session.activeTurn }
    }
  }
  return undefined
}

function failureText(error?: { message?: string }) {
  return error?.message || '请求失败，请稍后重试。'
}

export const useAgentStore = create<AgentState>((set, get) => ({
  sessions: {},
  provider: DEFAULT_PROVIDER,

  async loadProvider() {
    try {
      const response = await window.sova.invoke('settings.get')
      if (!response.ok || !response.data || typeof response.data.activeProvider !== 'string') return
      set({ provider: describeProvider(response.data) })
    } catch {
      // Keep the last known provider summary when settings cannot be read.
    }
  },

  setRole(sessionKey, role) {
    set((state) => {
      const session = state.sessions[sessionKey] ?? createSession(sessionKey)
      return {
        sessions: { ...state.sessions, [sessionKey]: { ...session, role } },
      }
    })
  },

  async startTurn(input) {
    const state = get()
    const session = state.sessions[input.sessionKey] ?? createSession(input.sessionKey)
    if (session.activeTurn) {
      const previous = session.activeTurn
      void window.sova
        .invoke('agent.cancelTurn', { sessionId: previous.sessionId, turnId: previous.turnId })
        .catch(() => {})
    }
    const role = input.role ?? session.role
    const turnId = crypto.randomUUID()
    const assistantId = crypto.randomUUID()
    const createdAt = new Date().toISOString()
    const userMessage: AgentMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      text: input.prompt,
      thinking: '',
      createdAt,
      citations: [],
      tools: [],
      cards: [],
      ...(input.selection
        ? {
            context: {
              documentTitle: input.documentTitle || '当前文档',
              anchor: input.selection,
              ...(input.surroundingContext ? { surroundingContext: input.surroundingContext } : {}),
              ...(input.highlightId ? { highlightId: input.highlightId } : {}),
            },
          }
        : {}),
    }
    const assistantMessage: AgentMessage = {
      id: assistantId,
      role: 'assistant',
      text: '',
      thinking: '',
      createdAt,
      roleId: role,
      pending: true,
      citations: [],
      tools: [],
      cards: [],
    }
    const nextSession: AgentSession = {
      ...session,
      role,
      messages: [
        ...session.messages.map((message) =>
          session.activeTurn?.assistantMessageId === message.id && message.pending
            ? settleTools({ ...message, pending: false, cancelled: true }, 'cancelled')
            : message,
        ),
        userMessage,
        assistantMessage,
      ],
      running: true,
      notice: undefined,
      activeTurn: { sessionId: session.sessionId, turnId, assistantMessageId: assistantId },
    }
    set({ sessions: { ...state.sessions, [input.sessionKey]: nextSession } })
    const request: AgentTurnRequest = {
      sessionId: session.sessionId,
      turnId,
      role,
      prompt: input.prompt,
      ...(input.action ? { action: input.action } : {}),
      ...(input.selection ? { selection: input.selection } : {}),
      ...(input.surroundingContext ? { surroundingContext: input.surroundingContext } : {}),
      ...(input.documentId ? { documentId: input.documentId } : {}),
      ...(input.currentPage ? { currentPage: input.currentPage } : {}),
    }
    try {
      const response = await window.sova.invoke('agent.startTurn', request)
      if (!response.ok) throw new Error(failureText(response.error))
    } catch (error) {
      const current = get().sessions[input.sessionKey]
      if (!current || current.activeTurn?.turnId !== turnId) return
      flushPendingDeltas()
      const afterFlush = get().sessions[input.sessionKey]
      if (!afterFlush || afterFlush.activeTurn?.turnId !== turnId) return
      set((latest) => ({
        sessions: {
          ...latest.sessions,
          [input.sessionKey]: {
            ...updateMessage(afterFlush, assistantId, (message) =>
              settleTools(
                {
                  ...message,
                  pending: false,
                  error:
                    error instanceof Error && error.message
                      ? error.message
                      : '请求失败，请稍后重试。',
                },
                'failed',
              ),
            ),
            running: false,
            activeTurn: undefined,
          },
        },
      }))
    }
  },

  async cancelTurn(sessionKey, options) {
    const session = get().sessions[sessionKey]
    const turn = session?.activeTurn
    if (!session || !turn) return
    const settle = () => {
      const current = get().sessions[sessionKey]
      if (!current || current.activeTurn?.turnId !== turn.turnId) return
      flushPendingDeltas()
      const flushed = get().sessions[sessionKey]
      if (!flushed || flushed.activeTurn?.turnId !== turn.turnId) return
      set((latest) => ({
        sessions: {
          ...latest.sessions,
          [sessionKey]: {
            ...updateMessage(flushed, turn.assistantMessageId, (message) =>
              settleTools({ ...message, pending: false, cancelled: true }, 'cancelled'),
            ),
            running: false,
            activeTurn: undefined,
            notice: undefined,
          },
        },
      }))
    }
    try {
      const response = await window.sova.invoke('agent.cancelTurn', {
        sessionId: turn.sessionId,
        turnId: turn.turnId,
      })
      if (!response.ok) throw new Error(failureText(response.error))
    } catch {
      const current = get().sessions[sessionKey]
      if (current?.activeTurn?.turnId === turn.turnId) {
        if (options?.settleOnFailure) {
          settle()
        } else {
          set((latest) => ({
            sessions: {
              ...latest.sessions,
              [sessionKey]: { ...current, notice: '停止生成失败，请重试。' },
            },
          }))
        }
      }
      return
    }
    // Settle the local turn even when the host reports cancelled=false (its terminal
    // event may have just missed an unmounted subscription), avoiding a stuck running state.
    settle()
  },

  async cancelAll() {
    const keys = Object.values(get().sessions)
      .filter((session) => session.activeTurn)
      .map((session) => session.key)
    await Promise.all(
      keys.map((key) => get().cancelTurn(key, { settleOnFailure: true })),
    )
  },

  async clearSession(sessionKey) {
    const session = get().sessions[sessionKey]
    if (!session) return
    const oldTurn = session.activeTurn
    const oldSessionId = session.sessionId
    for (const [key, entry] of [...pendingDeltas]) {
      if (entry.sessionKey === sessionKey) pendingDeltas.delete(key)
    }
    // Rotate the session id synchronously before any await so a new turn started while
    // the old cancel request is in flight can never be wiped by its late response.
    const nextSessionId = crypto.randomUUID()
    set((latest) => {
      const base = latest.sessions[sessionKey] ?? session
      return {
        sessions: {
          ...latest.sessions,
          [sessionKey]: {
            ...base,
            role: base.role,
            messages: [],
            running: false,
            activeTurn: undefined,
            notice: undefined,
            generation: base.generation + 1,
            sessionId: nextSessionId,
          },
        },
      }
    })
    try {
      const response = await window.sova.invoke('agent.cancelTurn', {
        sessionId: oldSessionId,
        turnId: oldTurn?.turnId ?? crypto.randomUUID(),
        clearSession: true,
      })
      if (!response.ok) throw new Error(failureText(response.error))
    } catch {
      // The new session id is already a fresh UUID, so the old backend history can never
      // be resurrected even if cleanup fails; surface a non-blocking notice instead.
      const current = get().sessions[sessionKey]
      if (current) {
        set((latest) => ({
          sessions: {
            ...latest.sessions,
            [sessionKey]: {
              ...(latest.sessions[sessionKey] ?? current),
              notice: '旧会话服务端清理失败，已切换到新会话。',
            },
          },
        }))
      }
    }
  },

  async saveCard(sessionKey, messageId, cardId) {
    const session = get().sessions[sessionKey]
    const message = session?.messages.find((item) => item.id === messageId)
    const card = message?.cards.find((item) => item.id === cardId)
    if (!session || !message || !card) return
    if (card.status === 'saving' || card.status === 'saved') return
    set((state) => ({
      sessions: {
        ...state.sessions,
        [sessionKey]: updateCard(state.sessions[sessionKey] ?? session, messageId, cardId, (item) => ({
          ...item,
          status: 'saving',
        })),
      },
    }))
    try {
      const response = await window.sova.invoke('cards.create', {
        title: card.draft.title,
        body: card.draft.body,
        tags: card.draft.tags,
        ...(card.draft.source ? { source: card.draft.source } : {}),
      })
      if (!response.ok) throw new Error()
      const latest = get().sessions[sessionKey]
      if (latest) {
        set((state) => ({
          sessions: {
            ...state.sessions,
            [sessionKey]: updateCard(latest, messageId, cardId, (item) => ({
              ...item,
              status: 'saved',
              cardId: response.data?.id,
            })),
          },
        }))
      }
      useShell.getState().bumpCardsVersion()
    } catch {
      const latest = get().sessions[sessionKey]
      if (latest) {
        set((state) => ({
          sessions: {
            ...state.sessions,
            [sessionKey]: updateCard(latest, messageId, cardId, (item) => ({
              ...item,
              status: 'error',
            })),
          },
        }))
      }
    }
  },

  handleStreamEvent({ sessionId, event }) {
    const matched = findActiveSession(get(), sessionId, event.turnId)
    if (!matched) return
    const sessionKey = matched.session.key
    const messageId = matched.turn.assistantMessageId
    if (event.type === 'delta.text') {
      queueDelta(sessionKey, messageId, 'text', event.text)
      return
    }
    if (event.type === 'delta.thinking') {
      queueDelta(sessionKey, messageId, 'thinking', event.text)
      return
    }
    const terminal = event.type === 'turn.completed' || event.type === 'turn.error'
    if (terminal) flushPendingDeltas()
    const latest = get()
    const current = latest.sessions[sessionKey]
    if (!current || current.activeTurn?.turnId !== event.turnId) return
    set((state) => {
      const active = state.sessions[sessionKey]
      if (!active || active.activeTurn?.turnId !== event.turnId) return state
      switch (event.type) {
        case 'tool.started':
          return {
            sessions: {
              ...state.sessions,
              [sessionKey]: updateMessage(active, messageId, (message) => ({
                ...message,
                tools: message.tools.some((tool) => tool.toolCallId === event.toolCallId)
                  ? message.tools
                  : [
                      ...message.tools,
                      {
                        toolCallId: event.toolCallId,
                        toolName: event.toolName,
                        state: 'running',
                        ...(event.summary ? { summary: event.summary } : {}),
                      },
                    ],
              })),
            },
          }
        case 'tool.completed':
          return {
            sessions: {
              ...state.sessions,
              [sessionKey]: updateMessage(active, messageId, (message) => ({
                ...message,
                tools: message.tools.map((tool) =>
                  tool.toolCallId === event.toolCallId
                    ? {
                        ...tool,
                        state: event.ok ? 'done' : 'failed',
                        ...(event.summary ? { summary: event.summary } : {}),
                      }
                    : tool,
                ),
              })),
            },
          }
        case 'citation.added':
          return {
            sessions: {
              ...state.sessions,
              [sessionKey]: updateMessage(active, messageId, (message) => {
                const duplicate = message.citations.some(
                  (item) =>
                    item.anchor.documentId === event.citation.anchor.documentId &&
                    item.anchor.page === event.citation.anchor.page,
                )
                return duplicate
                  ? message
                  : { ...message, citations: [...message.citations, event.citation] }
              }),
            },
          }
        case 'card.suggested':
          return {
            sessions: {
              ...state.sessions,
              [sessionKey]: updateMessage(active, messageId, (message) => ({
                ...message,
                cards: [
                  ...message.cards,
                  { id: crypto.randomUUID(), draft: event.draft, status: 'idle' },
                ],
              })),
            },
          }
        case 'turn.completed':
          return {
            sessions: {
              ...state.sessions,
              [sessionKey]: {
                ...updateMessage(active, messageId, (message) => ({
                  ...settleTools(message, 'failed'),
                  pending: false,
                })),
                running: false,
                activeTurn: undefined,
              },
            },
          }
        case 'turn.error':
          return {
            sessions: {
              ...state.sessions,
              [sessionKey]: {
                ...updateMessage(active, messageId, (message) => {
                  const cancelled = event.code === 'CANCELLED'
                  return {
                    ...settleTools(message, cancelled ? 'cancelled' : 'failed'),
                    pending: false,
                    ...(cancelled
                      ? { cancelled: true }
                      : { error: event.message || '模型服务请求失败，请稍后重试。' }),
                  }
                }),
                running: false,
                activeTurn: undefined,
              },
            },
          }
        default:
          return state
      }
    })
  },
}))

export function selectSession(sessions: Record<string, AgentSession>, sessionKey: string) {
  return sessions[sessionKey] ?? EMPTY_SESSION
}

let streamSubscriberCount = 0
let streamUnsubscribe: (() => void) | undefined

/**
 * Reference-counted single subscription shared by all mounted panels, so stream
 * deltas are appended to the store exactly once no matter how many panels are open.
 */
export function acquireAgentStreamSubscription(): () => void {
  if (!streamUnsubscribe) {
    streamUnsubscribe = window.sova.on('agent.streamEvent', (payload) => {
      useAgentStore.getState().handleStreamEvent(payload)
    })
  }
  streamSubscriberCount += 1
  let released = false
  return () => {
    if (released) return
    released = true
    streamSubscriberCount = Math.max(0, streamSubscriberCount - 1)
    if (streamSubscriberCount === 0) {
      const unsubscribe = streamUnsubscribe
      streamUnsubscribe = undefined
      unsubscribe?.()
    }
  }
}
