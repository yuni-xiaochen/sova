import type { AgentStreamPushEvent } from '../../shared/ipc.ts'
import { type Handlers, invalid, RequestError } from './result.ts'

export function createAgent(push: (payload: AgentStreamPushEvent) => void) {
  const turns = new Map<string, ReturnType<typeof setInterval>>()
  const chunks = [
    '先读一遍本页，',
    '找出一个关键概念。',
    '试着用自己的话解释它，',
    '再举一个具体的例子。',
  ]
  return {
    'agent.startTurn': ({ sessionId, turnId, role, prompt }) => {
      if (!sessionId || !turnId || !prompt?.trim()) invalid()
      const key = JSON.stringify([sessionId, turnId])
      if (turns.has(key))
        throw new RequestError({ code: 'CONFLICT', message: 'Turn already active' })
      push({
        sessionId,
        event: { type: 'turn.started', turnId, role, startedAt: new Date().toISOString() },
      })
      let index = 0
      const timer = setInterval(() => {
        if (index < chunks.length) {
          push({ sessionId, event: { type: 'delta.text', turnId, text: chunks[index++] } })
        } else {
          clearInterval(timer)
          turns.delete(key)
          push({
            sessionId,
            event: { type: 'turn.completed', turnId, completedAt: new Date().toISOString() },
          })
        }
      }, 350)
      turns.set(key, timer)
      return { sessionId, turnId }
    },
    'agent.cancelTurn': ({ sessionId, turnId }) => {
      const key = JSON.stringify([sessionId, turnId])
      const timer = turns.get(key)
      if (!timer) return { turnId, cancelled: false }
      clearInterval(timer)
      turns.delete(key)
      push({
        sessionId,
        event: { type: 'turn.error', turnId, code: 'CANCELLED', message: 'Turn cancelled' },
      })
      return { turnId, cancelled: true }
    },
  } satisfies Partial<Handlers>
}
