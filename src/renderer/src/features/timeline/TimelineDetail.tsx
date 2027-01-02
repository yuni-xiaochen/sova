import { Award, ArrowLeft, CalendarDays, Check, Flag, Pencil } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { KnowledgeCard } from '../../../../shared/knowledge.ts'
import { Button } from '../../components/ui/Button.tsx'
import { collect } from '../portfolio/actions.ts'
import { useShell } from '../shell/store.ts'
import { areas, isComplete, localDay, mapEntries, toggleStatus } from '../workspace/entries.ts'

function back() {
  const row = document.querySelector<HTMLButtonElement>('.time-event[aria-pressed=true]')
  useShell.setState({ focusedId: undefined })
  row?.focus({ preventScroll: true })
}

export function TimelineDetail({ id }: { id: string }) {
  const version = useShell((s) => s.cardsVersion)
  const spaces = useShell((s) => s.spaces)
  const [card, setCard] = useState<KnowledgeCard>()
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    let current = true
    setFailed(false)
    window.sova.invoke('cards.get', { cardId: id }).then((result) => {
      if (!current) return
      if (result.ok && result.data.event && !result.data.source) setCard(result.data)
      else if (!result.ok && result.error.code === 'NOT_FOUND') back()
      else setFailed(true)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [id, version, retry])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useShell.getState()
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      if (e.target instanceof Element && e.target.closest('[role="dialog"]')) return
      if (!s.editor && !s.portfolioDialog && !s.previewOpen && !s.settingsOpen) back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  async function toggle() {
    if (!card || busy) return
    setBusy(true)
    setError(false)
    try {
      const result = await window.sova.invoke('cards.update', { cardId: id, tags: toggleStatus(card) })
      if (!result.ok) throw new Error()
      setCard(result.data)
      useShell.getState().bumpCardsVersion()
    } catch { setError(true) }
    finally { setBusy(false) }
  }

  const entry = card && mapEntries([card], spaces, [])[0]
  const space = spaces.find((s) => s.id === entry?.projectId)
  const event = card?.event
  const done = card && isComplete(card)
  return <div className="context-pane time-detail" aria-label="经历详情">
    <Button onClick={back}><ArrowLeft />返回时间线</Button>
    {failed ? <p role="alert">详情加载失败。<Button onClick={() => setRetry(retry + 1)}>重试</Button></p>
      : !card || !entry || !event ? <div className="skeleton" aria-label="正在读取详情" /> : (
        <article className="context-block">
          <header>
            <span>{entry.kind === 'goal' ? '个人目标' : '成长记录'}</span>
            {event.milestone && <span className="time-flag"><Flag />里程碑</span>}
          </header>
          <h2>{card.title}</h2>
          <p className="time-location">{[space?.name, entry.area && areas[entry.area]].filter(Boolean).join(' · ')}</p>
          {card.body && <p className="time-content">{card.body}</p>}
          <div className="time-dates">
            <span><CalendarDays />{event.inferred ? '按创建日' : '发生于'} {event.day || '日期未知'}</span>
            {!event.inferred && <span>创建于 {localDay(new Date(card.createdAt))}</span>}
            {done && <span>已完成 · {event.completedAt ? localDay(new Date(event.completedAt)) : '日期未知'}</span>}
          </div>
          <div className="time-buttons">
            <Button disabled={busy} onClick={() => useShell.setState({ editor: entry })}><Pencil />编辑</Button>
            {entry.kind === 'journal' && <Button onClick={() => collect(id)}><Award />收为成果</Button>}
            {entry.kind === 'goal' && <Button disabled={busy} onClick={() => void toggle()}>
              <Check />{done ? '重新开启' : '完成目标'}
            </Button>}
          </div>
          {error && <p role="alert">更新失败，请重试。</p>}
        </article>
      )}
  </div>
}
