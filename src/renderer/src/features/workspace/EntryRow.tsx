import { Circle, CircleCheck, Flag, Layers, NotebookText } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useShell } from '../shell/store.ts'
import { areas, isComplete, localDay, toggleStatus, type Entry } from './entries.ts'

export function EntryRow({ entry, today = false }: { entry: Entry; today?: boolean }) {
  const { card, area, kind, day } = entry
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const fresh = useShell((s) => s.savedRecord?.id === card.id ? s.savedRecord.reveal ? 'reveal' : 'saved' : undefined)
  useEffect(() => {
    if (fresh !== 'reveal') return
    button.current?.focus({ preventScroll: true })
    button.current?.scrollIntoView?.({ block: 'nearest' })
  }, [fresh])
  const completed = isComplete(card)
  async function toggle() {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      const result = await window.sova.invoke('cards.update', {
        cardId: card.id, tags: toggleStatus(card),
      })
      if (!result.ok) throw new Error()
      useShell.getState().bumpCardsVersion()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const Icon = kind === 'knowledge' ? Layers : NotebookText
  return (
    <div className="entry-row" data-complete={completed} data-fresh={fresh}>
      {kind === 'goal' ? (
        <button className="control icon-button" disabled={busy} aria-pressed={completed}
          aria-label={(completed ? '重新开启 ' : '完成 ') + card.title}
          onClick={() => void toggle()}>
          {completed ? <CircleCheck /> : <Circle />}
        </button>
      ) : <Icon />}
      <button ref={button} className="control entry-open" onFocus={() => useShell.setState({ focusedId: card.id })}
        onClick={() => useShell.setState({ editor: entry, focusedId: card.id })} title={card.title}>
        <span className="truncate">{card.title}</span>
        {card.event?.milestone && <Flag aria-label="里程碑" className="event-flag" />}
        {card.event?.inferred && <small>按创建日</small>}
        {area && <small>{areas[area]}</small>}
        {today && kind === 'goal' && <small className="goal-status">进行中</small>}
        {today && kind !== 'goal' && day === localDay(new Date(card.createdAt)) && <time dateTime={card.createdAt}>
          {new Date(card.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
        </time>}
        {!today && day && (
          <time dateTime={day} title={day}>
            {(day.startsWith(String(new Date().getFullYear())) ? day.slice(5) : day).replaceAll('-', '/')}
          </time>
        )}
      </button>
      {failed && <span role="alert">更新失败，请重试</span>}
    </div>
  )
}
