import { Tabs } from '@base-ui/react/tabs'
import { Layers, Sparkles } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { AgentChatPanel } from '../agents/AgentChatPanel.tsx'
import { selectedDocument, useShell } from './store.ts'

import type {
  CitationJumpTarget,
  KnowledgeCard,
  NormalizedRect,
} from '../../../../shared/index.ts'
import type { SelectionActionEvent } from './store.ts'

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
          className="knowledge-card"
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

function EmptyCards({ hasDocument }: { hasDocument: boolean }) {
  return (
    <div className="cards-empty">
      <Layers />
      <h2>{hasDocument ? '暂无知识卡片' : '还没有打开文档'}</h2>
      <p>
        {hasDocument
          ? '在原文中选中文字，点击「收入知识卡片」即可保存。'
          : '打开 PDF 后，可以在这里回顾摘录，点击页码跳回原文。'}
      </p>
    </div>
  )
}

function Cards({ documentId, active }: { documentId?: string; active: boolean }) {
  const pending = useShell((s) => s.pendingSelectionAction)
  const cardsVersion = useShell((s) => s.cardsVersion)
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
      useShell.getState().bumpCardsVersion()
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
  }, [documentId, revision, active, cardsVersion])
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
        <EmptyCards hasDocument={false} />
      ) : error ? (
        <p role="alert">
          读取卡片失败<Button onClick={() => refresh((n) => n + 1)}>重试</Button>
        </p>
      ) : !cards ? (
        <div className="skeleton" aria-label="正在加载卡片" />
      ) : cards.length ? (
        <CardList cards={cards} />
      ) : (
        <EmptyCards hasDocument />
      )}
    </>
  )
}

export function InspectorPane() {
  const tab = useShell((s) => s.tab)
  const doc = useShell(selectedDocument)
  const reading = useShell((s) => s.view === 'reader')
  return (
    <Tabs.Root
      value={reading ? tab : 'tutor'}
      className="flex h-full flex-col"
      onValueChange={(value) => useShell.setState({ tab: value === 'cards' ? 'cards' : 'tutor' })}
    >
      <Tabs.List className="toolbar" aria-label={reading ? '伴读工具' : '助手工具'}>
        <Tabs.Tab value="tutor">
          <Sparkles />
          {reading ? 'AI 伴读' : '智能助手'}
        </Tabs.Tab>
        {reading && <Tabs.Tab value="cards">
          <Layers />
          知识卡片
        </Tabs.Tab>}
      </Tabs.List>
      <Tabs.Panel value="tutor" className="inspector-content agent-panel-host" keepMounted>
        <AgentChatPanel global={!reading} />
      </Tabs.Panel>
      <Tabs.Panel value="cards" className="inspector-content" keepMounted>
        <Cards documentId={doc?.id} active={reading && tab === 'cards'} />
      </Tabs.Panel>
    </Tabs.Root>
  )
}
