import type { WebContents } from 'electron'
import type { DocumentAnchor } from '../../shared/document.ts'
import { IPC_EVENT_CHANNELS, type AgentStreamPushEvent } from '../../shared/ipc.ts'
import { type Handlers, invalid, RequestError } from './result.ts'

function push(sender: WebContents, payload: AgentStreamPushEvent) {
  if (!sender.isDestroyed()) sender.send(IPC_EVENT_CHANNELS.agentStreamEvent, payload)
}

interface TurnRecord {
  state: 'validating' | 'streaming'
  cancelled: boolean
  terminalSent: boolean
  timer?: ReturnType<typeof setInterval>
  documentId?: string
}

interface SessionTurns {
  sender: WebContents
  turns: Map<string, TurnRecord>
  onDestroyed: () => void
}

export function createAgent(requirePage: (selection: DocumentAnchor) => void | Promise<void>) {
  const sessions = new Set<SessionTurns>()
  const bySender = new WeakMap<WebContents, SessionTurns>()

  function releaseIfEmpty(session: SessionTurns) {
    if (session.turns.size > 0) return
    sessions.delete(session)
    bySender.delete(session.sender)
    session.sender.removeListener('destroyed', session.onDestroyed)
  }

  function sessionFor(sender: WebContents) {
    const existing = bySender.get(sender)
    if (existing) return existing
    const session: SessionTurns = {
      sender,
      turns: new Map(),
      onDestroyed: () => {
        for (const record of session.turns.values()) {
          if (record.timer) clearInterval(record.timer)
        }
        session.turns.clear()
        sessions.delete(session)
        bySender.delete(sender)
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
    if (record.timer) clearInterval(record.timer)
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
    for (const session of [...sessions]) {
      for (const [key, record] of [...session.turns]) {
        if (record.documentId && ids.has(record.documentId)) {
          const turnId = JSON.parse(key)[1] as string
          cancelRecord(session, key, record, turnId)
        }
      }
    }
  }

  const chunks = [
    '先读一遍本页，',
    '找出一个关键概念。',
    '试着用自己的话解释它，',
    '再举一个具体的例子。',
  ]
  const handlers = {
    'agent.startTurn': async ({ sessionId, turnId, role, prompt, selection }, sender) => {
      if (!sessionId || !turnId || !prompt?.trim()) invalid()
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
        documentId: selection?.documentId ?? sessionId,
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
      record.state = 'streaming'
      push(sender, {
        sessionId,
        event: { type: 'turn.started', turnId, role, startedAt: new Date().toISOString() },
      })
      let index = 0
      const timer = setInterval(() => {
        if (
          record.cancelled ||
          record.terminalSent ||
          session.turns.get(key) !== record ||
          sender.isDestroyed()
        ) {
          clearInterval(timer)
          if (session.turns.get(key) === record) {
            session.turns.delete(key)
            releaseIfEmpty(session)
          }
          return
        }
        if (index < chunks.length) {
          push(sender, { sessionId, event: { type: 'delta.text', turnId, text: chunks[index++] } })
        } else {
          clearInterval(timer)
          session.turns.delete(key)
          record.terminalSent = true
          releaseIfEmpty(session)
          push(sender, {
            sessionId,
            event: { type: 'turn.completed', turnId, completedAt: new Date().toISOString() },
          })
        }
      }, 350)
      record.timer = timer
      return { sessionId, turnId }
    },
    'agent.cancelTurn': ({ sessionId, turnId }, sender) => {
      const session = bySender.get(sender)
      if (!session) return { turnId, cancelled: false }
      const key = JSON.stringify([sessionId, turnId])
      const record = session.turns.get(key)
      if (!record) return { turnId, cancelled: false }
      const cancelled = cancelRecord(session, key, record, turnId)
      return { turnId, cancelled }
    },
  } satisfies Partial<Handlers>
  return { ...handlers, cancelDocumentTurns }
}
