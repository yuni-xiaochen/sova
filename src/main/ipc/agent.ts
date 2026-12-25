import type { WebContents } from 'electron'
import type { DocumentAnchor } from '../../shared/document.ts'
import { IPC_EVENT_CHANNELS, type AgentStreamPushEvent } from '../../shared/ipc.ts'
import { type Handlers, invalid, RequestError } from './result.ts'

function push(sender: WebContents, payload: AgentStreamPushEvent) {
  if (!sender.isDestroyed()) sender.send(IPC_EVENT_CHANNELS.agentStreamEvent, payload)
}

export function createAgent(requirePage: (selection: DocumentAnchor) => void | Promise<void>) {
  const windows = new WeakMap<WebContents, Map<string, ReturnType<typeof setInterval>>>()

  function turnsFor(sender: WebContents) {
    const existing = windows.get(sender)
    if (existing) return existing
    const turns = new Map<string, ReturnType<typeof setInterval>>()
    windows.set(sender, turns)
    sender.once('destroyed', () => {
      for (const timer of turns.values()) clearInterval(timer)
      turns.clear()
      windows.delete(sender)
    })
    return turns
  }
  const chunks = [
    '先读一遍本页，',
    '找出一个关键概念。',
    '试着用自己的话解释它，',
    '再举一个具体的例子。',
  ]
  return {
    'agent.startTurn': async ({ sessionId, turnId, role, prompt, selection }, sender) => {
      if (!sessionId || !turnId || !prompt?.trim()) invalid()
      if (selection) await requirePage(selection)
      const turns = turnsFor(sender)
      const key = JSON.stringify([sessionId, turnId])
      if (turns.has(key))
        throw new RequestError({ code: 'CONFLICT', message: 'Turn already active' })
      push(sender, {
        sessionId,
        event: { type: 'turn.started', turnId, role, startedAt: new Date().toISOString() },
      })
      let index = 0
      const timer = setInterval(() => {
        if (index < chunks.length) {
          push(sender, { sessionId, event: { type: 'delta.text', turnId, text: chunks[index++] } })
        } else {
          clearInterval(timer)
          turns.delete(key)
          push(sender, {
            sessionId,
            event: { type: 'turn.completed', turnId, completedAt: new Date().toISOString() },
          })
        }
      }, 350)
      turns.set(key, timer)
      return { sessionId, turnId }
    },
    'agent.cancelTurn': ({ sessionId, turnId }, sender) => {
      const turns = windows.get(sender)
      const key = JSON.stringify([sessionId, turnId])
      const timer = turns?.get(key)
      if (!turns || !timer) return { turnId, cancelled: false }
      clearInterval(timer)
      turns.delete(key)
      push(sender, {
        sessionId,
        event: { type: 'turn.error', turnId, code: 'CANCELLED', message: 'Turn cancelled' },
      })
      return { turnId, cancelled: true }
    },
  } satisfies Partial<Handlers>
}
