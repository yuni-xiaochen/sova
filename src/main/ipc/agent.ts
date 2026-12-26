import type { WebContents } from 'electron'
import type { AgentHostLike } from '../../agent-host/index.ts'
import type { AgentStreamEvent, AgentTurnRequest } from '../../shared/agent.ts'
import { hasConflictingDocumentIds, resolveAuthorizedDocumentId } from '../../shared/agent.ts'
import type { DocumentAnchor } from '../../shared/document.ts'
import { IPC_EVENT_CHANNELS, type AgentStreamPushEvent } from '../../shared/ipc.ts'
import { type Handlers, invalid, RequestError } from './result.ts'

function push(sender: WebContents, payload: AgentStreamPushEvent) {
  if (!sender.isDestroyed()) sender.send(IPC_EVENT_CHANNELS.agentStreamEvent, payload)
}

function isTerminal(event: AgentStreamEvent) {
  return event.type === 'turn.completed' || event.type === 'turn.error'
}

interface TurnRecord {
  state: 'validating' | 'streaming'
  cancelled: boolean
  terminalSent: boolean
  startedSent: boolean
  documentId?: string
  boundDocumentId?: string | null
  controller?: AbortController
  iterator?: AsyncIterator<AgentStreamEvent>
  releaseFirst?: () => void
}

interface SessionTurns {
  sender: WebContents
  turns: Map<string, TurnRecord>
  onDestroyed: () => void
}

export type AgentHostPort = Pick<AgentHostLike, 'streamTurn'> &
  Partial<Pick<AgentHostLike, 'clearDocumentSessions' | 'clearSession'>>

export function createAgent(
  requirePage: (selection: DocumentAnchor) => void | Promise<void>,
  host: AgentHostPort,
) {
  const sessions = new Set<SessionTurns>()
  const bySender = new WeakMap<WebContents, SessionTurns>()
  const sessionDocuments = new Map<string, string | null>()
  const MAX_SESSION_BINDINGS = 128
  let disposed = false

  function hasSessionDocumentConflict(
    sessionId: string,
    boundDocument: string | null,
    ignoreKey?: string,
  ): boolean {
    const existing = sessionDocuments.get(sessionId)
    if (existing !== undefined && existing !== boundDocument) return true
    for (const session of sessions) {
      for (const [key, record] of session.turns) {
        if (key === ignoreKey || record.cancelled || record.terminalSent) continue
        if (JSON.parse(key)[0] !== sessionId) continue
        if (record.boundDocumentId !== undefined && record.boundDocumentId !== boundDocument) {
          return true
        }
      }
    }
    return false
  }

  function registerSessionDocument(sessionId: string, documentId: string | null) {
    const existing = sessionDocuments.get(sessionId)
    if (existing !== undefined) {
      if (existing !== documentId) return
      sessionDocuments.delete(sessionId)
    }
    sessionDocuments.set(sessionId, documentId)
    while (sessionDocuments.size > MAX_SESSION_BINDINGS) {
      const oldest = sessionDocuments.keys().next().value
      if (oldest === undefined) break
      sessionDocuments.delete(oldest)
      host.clearSession?.(oldest)
    }
  }

  function releaseIfEmpty(session: SessionTurns) {
    if (session.turns.size > 0) return
    sessions.delete(session)
    bySender.delete(session.sender)
    session.sender.removeListener('destroyed', session.onDestroyed)
  }

  function stopRecord(record: TurnRecord) {
    record.releaseFirst?.()
    if (record.controller) record.controller.abort()
    const iterator = record.iterator
    record.iterator = undefined
    if (iterator?.return) {
      void Promise.resolve()
        .then(() => iterator.return!())
        .catch(() => {})
    }
  }

  function sessionFor(sender: WebContents) {
    const existing = bySender.get(sender)
    if (existing) return existing
    const session: SessionTurns = {
      sender,
      turns: new Map(),
      onDestroyed: () => {
        const documentIds = new Set<string>()
        for (const [key, record] of session.turns) {
          const sessionId = JSON.parse(key)[0] as string
          sessionDocuments.delete(sessionId)
          record.cancelled = true
          record.terminalSent = true
          if (record.documentId) documentIds.add(record.documentId)
          stopRecord(record)
        }
        session.turns.clear()
        sessions.delete(session)
        bySender.delete(sender)
        session.sender.removeListener('destroyed', session.onDestroyed)
        for (const [boundSessionId, boundDocument] of [...sessionDocuments]) {
          if (boundDocument !== null && documentIds.has(boundDocument)) {
            sessionDocuments.delete(boundSessionId)
          }
        }
        if (documentIds.size > 0) host.clearDocumentSessions?.([...documentIds])
      },
    }
    sessions.add(session)
    bySender.set(sender, session)
    sender.once('destroyed', session.onDestroyed)
    return session
  }

  function cancelRecord(session: SessionTurns, key: string, record: TurnRecord, turnId: string) {
    if (record.terminalSent) return false
    record.cancelled = true
    record.terminalSent = true
    stopRecord(record)
    if (session.turns.get(key) === record) session.turns.delete(key)
    push(session.sender, {
      sessionId: JSON.parse(key)[0] as string,
      event: { type: 'turn.error', turnId, code: 'CANCELLED', message: 'Turn cancelled' },
    })
    releaseIfEmpty(session)
    return true
  }

  function cancelDocumentTurns(documentIds: string[]) {
    const ids = new Set(documentIds)
    for (const [sessionId, bound] of [...sessionDocuments]) {
      if (ids.has(sessionId) || (bound !== null && ids.has(bound))) sessionDocuments.delete(sessionId)
    }
    for (const session of [...sessions]) {
      for (const [key, record] of [...session.turns]) {
        if (record.documentId && ids.has(record.documentId)) {
          const turnId = JSON.parse(key)[1] as string
          cancelRecord(session, key, record, turnId)
        }
      }
    }
    if (ids.size > 0) host.clearDocumentSessions?.([...ids])
  }

  function isActive(
    session: SessionTurns,
    key: string,
    record: TurnRecord,
    sender: WebContents,
  ) {
    return (
      !record.cancelled &&
      !record.terminalSent &&
      session.turns.get(key) === record &&
      !sender.isDestroyed()
    )
  }

  function emitTerminal(
    session: SessionTurns,
    key: string,
    record: TurnRecord,
    event: AgentStreamEvent,
  ) {
    const sessionId = JSON.parse(key)[0] as string
    record.terminalSent = true
    if (session.turns.get(key) === record) session.turns.delete(key)
    if (event.type === 'turn.completed' && record.boundDocumentId !== undefined) {
      // Bindings follow real history creation, mirroring PiProvider's history lifecycle.
      registerSessionDocument(sessionId, record.boundDocumentId)
    }
    push(session.sender, { sessionId, event })
    releaseIfEmpty(session)
  }

  const handlers = {
    'agent.startTurn': async (request: AgentTurnRequest, sender) => {
      const { sessionId, turnId, prompt, selection, documentId } = request
      if (!sessionId || !turnId || !prompt?.trim()) invalid()
      if (disposed) {
        throw new RequestError({ code: 'CANCELLED', message: 'Agent host is shutting down' })
      }
      if (hasConflictingDocumentIds(request)) invalid()
      const authorizedDocumentId = resolveAuthorizedDocumentId(request)
      const boundDocument = authorizedDocumentId ?? null
      if (hasSessionDocumentConflict(sessionId, boundDocument)) {
        throw new RequestError({
          code: 'CONFLICT',
          message: 'Session is bound to another document',
        })
      }
      const session = sessionFor(sender)
      const key = JSON.stringify([sessionId, turnId])
      if (session.turns.has(key)) {
        releaseIfEmpty(session)
        throw new RequestError({ code: 'CONFLICT', message: 'Turn already active' })
      }
      const record: TurnRecord = {
        state: 'validating',
        cancelled: false,
        terminalSent: false,
        startedSent: false,
        documentId: authorizedDocumentId ?? sessionId,
        boundDocumentId: boundDocument,
        controller: new AbortController(),
      }
      session.turns.set(key, record)
      try {
        if (selection) await requirePage(selection)
      } catch (error) {
        if (session.turns.get(key) === record) {
          session.turns.delete(key)
          releaseIfEmpty(session)
          throw error
        }
        // The turn was already cancelled (CANCELLED sent) or the sender was destroyed.
        if (record.cancelled || record.terminalSent || session.turns.get(key) === undefined) {
          return { sessionId, turnId }
        }
        throw error
      }
      if (session.turns.get(key) !== record || record.cancelled || sender.isDestroyed()) {
        if (session.turns.get(key) === record) {
          session.turns.delete(key)
          releaseIfEmpty(session)
        }
        return { sessionId, turnId }
      }
      if (hasSessionDocumentConflict(sessionId, boundDocument, key)) {
        session.turns.delete(key)
        releaseIfEmpty(session)
        throw new RequestError({
          code: 'CONFLICT',
          message: 'Session is bound to another document',
        })
      }
      record.state = 'streaming'
      const controller = record.controller ?? new AbortController()
      record.controller = controller
      let iterator: AsyncIterator<AgentStreamEvent>
      try {
        iterator = host.streamTurn(request, controller.signal)[Symbol.asyncIterator]()
      } catch {
        record.terminalSent = true
        session.turns.delete(key)
        releaseIfEmpty(session)
        push(sender, {
          sessionId,
          event: {
            type: 'turn.error',
            turnId,
            code: 'PROVIDER_ERROR',
            message: '模型服务请求失败，请稍后重试。',
          },
        })
        return { sessionId, turnId }
      }
      record.iterator = iterator
      let firstSettled = false
      let resolveFirst!: () => void
      const firstEvent = new Promise<void>((resolve) => {
        resolveFirst = resolve
      })
      record.releaseFirst = () => {
        if (firstSettled) return
        firstSettled = true
        resolveFirst()
      }

      void (async () => {
        try {
          while (true) {
            const { value: event, done } = await iterator.next()
            if (done) break
            if (!isActive(session, key, record, sender)) {
              record.releaseFirst?.()
              return
            }
            if (!event || event.turnId !== turnId) continue
            if (event.type === 'turn.started') {
              if (record.startedSent) {
                record.releaseFirst?.()
                continue
              }
              record.startedSent = true
            }
            if (isTerminal(event)) {
              record.releaseFirst?.()
              emitTerminal(session, key, record, event)
              return
            }
            push(sender, { sessionId, event })
            record.releaseFirst?.()
          }
          record.releaseFirst?.()
          if (isActive(session, key, record, sender) && !record.terminalSent) {
            emitTerminal(session, key, record, {
              type: 'turn.error',
              turnId,
              code: 'PROVIDER_ERROR',
              message: '模型服务未返回结果，请稍后重试。',
            })
          }
        } catch {
          record.releaseFirst?.()
          if (isActive(session, key, record, sender) && !record.terminalSent) {
            emitTerminal(session, key, record, {
              type: 'turn.error',
              turnId,
              code: 'PROVIDER_ERROR',
              message: '模型服务请求失败，请稍后重试。',
            })
          }
        } finally {
          record.releaseFirst?.()
          if (record.iterator === iterator) record.iterator = undefined
          if (iterator.return) {
            void Promise.resolve()
              .then(() => iterator.return!())
              .catch(() => {})
          }
        }
      })()

      await firstEvent
      return { sessionId, turnId }
    },
    'agent.cancelTurn': ({ sessionId, turnId, clearSession }, sender) => {
      let cancelled = false
      const session = bySender.get(sender)
      if (session) {
        const key = JSON.stringify([sessionId, turnId])
        const record = session.turns.get(key)
        if (record) cancelled = cancelRecord(session, key, record, turnId)
      }
      if (clearSession) {
        for (const activeSession of [...sessions]) {
          for (const [key, record] of [...activeSession.turns]) {
            const [existingSessionId, existingTurnId] = JSON.parse(key) as [string, string]
            if (existingSessionId === sessionId) {
              cancelRecord(activeSession, key, record, existingTurnId)
            }
          }
        }
        sessionDocuments.delete(sessionId)
        host.clearSession?.(sessionId)
      }
      return { turnId, cancelled }
    },
  } satisfies Partial<Handlers>

  function dispose() {
    if (disposed) return
    disposed = true
    sessionDocuments.clear()
    for (const session of [...sessions]) {
      for (const record of session.turns.values()) {
        record.cancelled = true
        record.terminalSent = true
        stopRecord(record)
      }
      session.turns.clear()
      sessions.delete(session)
      bySender.delete(session.sender)
      session.sender.removeListener('destroyed', session.onDestroyed)
    }
  }

  return { ...handlers, cancelDocumentTurns, dispose }
}
