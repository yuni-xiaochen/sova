import { Tabs } from '@base-ui/react/tabs'
import { ArrowUpRight, Layers, MessagesSquare, Square } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { Owl } from '../../components/ui/Owl.tsx'
import { selectedDocument, useShell } from './store.ts'

import type {
  CitationJumpTarget,
  KnowledgeCard,
  NormalizedRect,
  SelectionAction,
} from '../../../../shared/index.ts'
import type { SelectionActionEvent } from './store.ts'

const labels: Record<SelectionAction, string> = {
  explain: '大白话解释',
  'derive-formula': '推导公式',
  example: '举例子',
  'save-card': '收入知识卡片',
  'add-vocab': '加入生词本',
}

function Citation({
  target,
  highlightId,
  rects,
}: {
  target: CitationJumpTarget
  highlightId?: string
  rects?: NormalizedRect[]
}) {
  const jump = useShell((s) => s.jumpToAnchor)
  return (
    <Button
      className="badge text-accent tabular-nums"
      title={target.label}
      onClick={() => void jump(target, highlightId, rects)}
    >
      P.{target.anchor.page}
    </Button>
  )
}

function Tutor({ documentId }: { documentId: string }) {
  const pending = useShell((s) => s.pendingSelectionAction)
  const [context, setContext] = useState<SelectionActionEvent>()
  const [citations, setCitations] = useState<CitationJumpTarget[]>([])
  const turn = useRef<{ sessionId: string; turnId: string } | null>(null)
  const [running, setRunning] = useState(false)
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState(false)
  const prompt = '我该如何阅读这一页？'

  useEffect(() => {
    const off = window.sova.on('agent.streamEvent', ({ sessionId, event }) => {
      if (
        !turn.current ||
        sessionId !== turn.current.sessionId ||
        event.turnId !== turn.current.turnId
      )
        return
      if (event.type === 'delta.text') setAnswer((prev) => prev + event.text)
      if (event.type === 'citation.added') setCitations((prev) => [...prev, event.citation])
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
      if (turn.current) void window.sova.invoke('agent.cancelTurn', turn.current)
      turn.current = null
    }
  }, [])

  async function start(event?: SelectionActionEvent) {
    if (turn.current) void window.sova.invoke('agent.cancelTurn', turn.current)
    const request = {
      sessionId: event?.anchor.documentId ?? documentId,
      turnId: crypto.randomUUID(),
    }
    turn.current = request
    setContext(event)
    setCitations([])
    setRunning(true)
    setAnswer('')
    setError(false)
    try {
      const started = await window.sova.invoke('agent.startTurn', {
        ...request,
        role: 'tutor',
        prompt: event ? labels[event.action] : prompt,
        ...(event
          ? {
              action: event.action,
              selection: event.anchor,
              surroundingContext: event.surroundingContext,
            }
          : {}),
      })
      if (!started.ok) throw new Error()
    } catch {
      if (turn.current === request) {
        turn.current = null
        setRunning(false)
        setError(true)
      }
    }
  }

  useEffect(() => {
    if (!pending || pending.action === 'save-card') return
    const state = useShell.getState()
    if (state.pendingSelectionAction?.id !== pending.id) return
    state.clearPendingSelectionAction(pending.id)
    void start(pending)
  }, [pending])

  async function demo() {
    const request = turn.current
    if (!request) return start()
    const cancelled = await window.sova.invoke('agent.cancelTurn', request)
    if (!cancelled.ok && turn.current === request) setError(true)
  }

  return (
    <div className="tutor">
      <div className="flex items-center gap-2">
        <Owl />
        <strong>伴读助教</strong>
        <span className="badge">演示</span>
      </div>
      {context ? (
        <article className="mt-3 rounded-[var(--radius-card)] bg-surface p-3">
          <strong>{labels[context.action]}</strong>
          <p className="text-caption text-muted">{context.documentTitle}</p>
          <blockquote className="my-2 line-clamp-5">{context.anchor.exactQuote}</blockquote>
          <Citation
            target={{ label: context.documentTitle, anchor: context.anchor }}
            rects={context.anchor.rects}
            highlightId={context.highlightId}
          />
        </article>
      ) : (
        <p className="mt-3 text-secondary">从当前页开始，试试一段伴读建议。</p>
      )}
      <Button className="demo mt-4" onClick={demo} disabled={!documentId && !running}>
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
        {citations.map((citation, i) => (
          <Citation key={i} target={citation} />
        ))}
      </div>
      {error && <p role="alert">演示请求失败，请重试。</p>}
    </div>
  )
}

function CardList({ cards }: { cards: KnowledgeCard[] }) {
  const root = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 0 })
  const long = cards.length > 40
  const rowHeight = 160
  useLayoutEffect(() => {
    const container = root.current?.closest<HTMLElement>('.inspector-content')
    if (!container || !long) return
    function update() {
      setView({ top: container!.scrollTop, height: container!.clientHeight })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(container)
    container.addEventListener('scroll', update)
    return () => {
      observer.disconnect()
      container.removeEventListener('scroll', update)
    }
  }, [long])
  const first = long ? Math.max(0, Math.floor(view.top / rowHeight) - 2) : 0
  const visible = long
    ? cards.slice(first, Math.ceil((view.top + view.height) / rowHeight) + 2)
    : cards
  return (
    <div
      ref={root}
      style={long ? { height: rowHeight * cards.length, paddingTop: first * rowHeight } : undefined}
    >
      {visible.map(({ id, source, title, body }) => (
        <article
          key={id}
          className="mb-3 overflow-hidden rounded-[var(--radius-card)] bg-surface p-3"
          style={long ? { height: rowHeight - 12 } : undefined}
        >
          <strong className={long ? 'line-clamp-1' : undefined}>{title}</strong>
          {title !== body && <p className={long ? 'my-2 line-clamp-2' : 'my-2'}>{body}</p>}
          {source && (
            <div className="mt-2 flex items-center gap-1 text-caption text-muted">
              <span className="truncate">{source.documentTitle}</span>
              <Citation
                target={{
                  label: source.documentTitle,
                  anchor: {
                    documentId: source.documentId,
                    page: source.page,
                    exactQuote: source.exactQuote ?? source.quote ?? '',
                    prefix: source.prefix,
                    suffix: source.suffix,
                    startOffset: source.startOffset,
                    endOffset: source.endOffset,
                    rects: source.rects,
                  },
                }}
                rects={source.rects}
                highlightId={source.highlightId}
              />
            </div>
          )}
        </article>
      ))}
    </div>
  )
}

function Cards({ documentId, active }: { documentId?: string; active: boolean }) {
  const pending = useShell((s) => s.pendingSelectionAction)
  const [cards, setCards] = useState<KnowledgeCard[]>()
  const [failures, setFailures] = useState<SelectionActionEvent[]>([])
  const saving = useRef(new Set<string>())
  const [retrying, setRetrying] = useState<Set<string>>(new Set())
  const [error, setError] = useState(false)
  const [revision, refresh] = useState(0)

  async function save(event: SelectionActionEvent) {
    const { id, anchor, documentTitle, highlightId } = event
    if (saving.current.has(id)) return
    saving.current.add(id)
    setRetrying(new Set(saving.current))
    try {
      const result = await window.sova.invoke('cards.create', {
        title: anchor.exactQuote.trim().slice(0, 48),
        body: anchor.exactQuote,
        source: {
          ...anchor,
          documentTitle,
          quote: anchor.exactQuote,
          highlightId,
        },
      })
      if (!result.ok) throw new Error()
      setFailures((items) => items.filter((item) => item.id !== id))
      refresh((n) => n + 1)
    } catch {
      setFailures((items) => (items.some((item) => item.id === id) ? items : [...items, event]))
    } finally {
      saving.current.delete(id)
      setRetrying(new Set(saving.current))
    }
  }
  useEffect(() => {
    if (pending?.action !== 'save-card') return
    const state = useShell.getState()
    if (state.pendingSelectionAction?.id !== pending.id) return
    state.clearPendingSelectionAction(pending.id)
    void save(pending)
  }, [pending])

  useEffect(() => {
    if (!active || !documentId) return
    let current = true
    setCards(undefined)
    setError(false)
    window.sova
      .invoke('cards.list', { documentId })
      .then((result) => {
        if (!current) return
        if (result.ok) setCards(result.data)
        else setError(true)
      })
      .catch(() => {
        if (current) setError(true)
      })
    return () => {
      current = false
    }
  }, [documentId, revision, active])
  return (
    <>
      {failures
        .filter((item) => item.anchor.documentId === documentId)
        .map((failure) => (
          <p role="alert" key={failure.id}>
            保存卡片失败「{failure.anchor.exactQuote.slice(0, 48)}」
            <Button disabled={retrying.has(failure.id)} onClick={() => void save(failure)}>
              重试
            </Button>
          </p>
        ))}
      {!documentId ? (
        <p>请选择文档</p>
      ) : error ? (
        <p role="alert">
          读取卡片失败<Button onClick={() => refresh((n) => n + 1)}>重试</Button>
        </p>
      ) : !cards ? (
        <div className="skeleton" aria-label="正在加载卡片" />
      ) : cards.length ? (
        <CardList cards={cards} />
      ) : (
        <p className="text-center text-secondary">暂无知识卡片</p>
      )}
    </>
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
        <Tutor documentId={doc?.id ?? ''} />
      </Tabs.Panel>
      <Tabs.Panel value="cards" className="inspector-content" keepMounted>
        <Cards documentId={doc?.id} active={tab === 'cards'} />
      </Tabs.Panel>
    </Tabs.Root>
  )
}
