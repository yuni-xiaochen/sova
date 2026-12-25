import { Tabs } from '@base-ui/react/tabs'
import { ArrowUpRight, Layers, MessagesSquare, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { Owl } from '../../components/ui/Owl.tsx'
import { selectedDocument, useShell } from './store.ts'

function Tutor({ documentId }: { documentId: string }) {
  const turn = useRef<string | null>(null)
  const [running, setRunning] = useState(false)
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState(false)
  const prompt = '我该如何阅读这一页？'

  useEffect(() => {
    if (!documentId) return
    const off = window.sova.on('agent.streamEvent', ({ sessionId, event }) => {
      if (sessionId !== documentId || event.turnId !== turn.current) return
      if (event.type === 'delta.text') setAnswer((prev) => prev + event.text)
      if (event.type === 'turn.completed' || event.type === 'turn.error') {
        turn.current = null
        setRunning(false)
        if (event.type === 'turn.error') {
          if (event.code === 'CANCELLED') setAnswer((prev) => prev + '（已停止）')
          else setError(true)
        }
      }
    })
    return () => {
      off()
      if (turn.current)
        void window.sova.invoke('agent.cancelTurn', { sessionId: documentId, turnId: turn.current })
    }
  }, [documentId])

  async function demo() {
    const turnId = turn.current ?? crypto.randomUUID()
    const request = { sessionId: documentId, turnId }
    if (turn.current) {
      const cancelled = await window.sova.invoke('agent.cancelTurn', request)
      if (!cancelled.ok && turn.current === turnId) setError(true)
      return
    }
    turn.current = turnId
    setRunning(true)
    setAnswer('')
    setError(false)
    const started = await window.sova.invoke('agent.startTurn', {
      ...request,
      role: 'tutor',
      prompt,
    })
    if (!started.ok && turn.current === turnId) {
      turn.current = null
      setRunning(false)
      setError(true)
    }
  }

  return (
    <div className="tutor">
      <div className="flex items-center gap-2">
        <Owl />
        <strong>伴读助教</strong>
        <span className="badge">演示</span>
      </div>
      <p className="mt-3 text-secondary">从当前页开始，试试一段伴读建议。</p>
      <Button className="demo mt-4" onClick={demo} disabled={!documentId}>
        {running ? (
          <>
            <Square />
            停止生成
          </>
        ) : (
          <>
            {prompt}
            <ArrowUpRight />
          </>
        )}
      </Button>
      <div aria-live="polite" className="mt-5">
        {running && !answer && <div className="skeleton" aria-label="正在生成" />}
        {answer}
      </div>
      {error && <p role="alert">演示请求失败，请重试。</p>}
    </div>
  )
}

export function InspectorPane() {
  const tab = useShell((s) => s.tab)
  const doc = useShell(selectedDocument)
  return (
    <Tabs.Root
      value={tab}
      className="flex h-full flex-col"
      onValueChange={(value) => useShell.setState({ tab: value === 'cards' ? 'cards' : 'tutor' })}
    >
      <Tabs.List className="toolbar" aria-label="伴读工具">
        <Tabs.Tab value="tutor">
          <MessagesSquare />
          伴读助教
        </Tabs.Tab>
        <Tabs.Tab value="cards">
          <Layers />
          知识卡片
        </Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="tutor" className="inspector-content" keepMounted>
        <Tutor key={doc?.id} documentId={doc?.id ?? ''} />
      </Tabs.Panel>
      <Tabs.Panel value="cards" className="inspector-content text-center text-secondary">
        <Layers className="mx-auto mb-3" />
        暂无知识卡片
      </Tabs.Panel>
    </Tabs.Root>
  )
}
