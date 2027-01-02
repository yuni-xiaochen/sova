import { Dialog } from '@base-ui/react/dialog'
import { CalendarDays, ChevronDown, CornerDownLeft, ExternalLink, Flag, Folder, Layers, Lightbulb, NotebookPen, Tag, Target, Trash2, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { validDay } from '../../../../shared/spaces.ts'
import { Button } from '../../components/ui/Button.tsx'
import { Impact } from '../portfolio/Impact.tsx'
import { useShell } from '../shell/store.ts'
import { areaKeys, areas, entryTags, isComplete, localDay, type Area, type Editor } from './entries.ts'
import { useToday } from './ContextPane.tsx'

const labels = { goal: '目标', journal: '成长记录', knowledge: '知识卡片' }
const icons = { goal: Target, journal: NotebookPen, knowledge: Layers }

export function EntryEditor({ editor }: { editor: Editor }) {
  const { card, kind, template } = editor
  const capture = kind === 'journal' && !card
  const today = useToday()
  const titleRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const saving = useRef(false)
  const Icon = icons[kind]
  const spaces = useShell((s) => s.spaces)
  const [projectId, setProject] = useState(editor.projectId)
  const [area, setArea] = useState<Area | ''>(editor.area ?? '')
  const [title, setTitle] = useState(card?.title ?? '')
  const [body, setBody] = useState(card?.body ?? template ?? '')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'delete' | 'discard'>()
  const [panel, setPanel] = useState<'details' | 'prompts' | 'date'>()
  const [day, setDay] = useState<string | undefined>(editor.day)
  const [milestone, setMilestone] = useState(card?.event?.milestone ?? false)
  const originalDay = card?.event?.day ?? localDay(card ? new Date(card.createdAt) : today)
  const occurred = day ?? originalDay
  const dateChanged = day !== undefined && (day !== originalDay || card?.event?.inferred)
  const flagChanged = milestone !== !!card?.event?.milestone
  const invalidDate = day !== undefined && !validDay(day)
  const [error, setError] = useState('')
  const source = card?.source
  const project = spaces.find((space) => space.id === projectId)
  const context = [project?.name, area && areas[area]].filter(Boolean).join(' · ')
  const dirty = dateChanged || flagChanged || title !== (card?.title ?? '') || body !== (card?.body ?? template ?? '') ||
    area !== (editor.area ?? '') || (projectId ?? '') !== (editor.projectId ?? '')

  function close() {
    useShell.setState({ editor: undefined })
  }

  function requestClose() {
    if (saving.current) return
    if (confirm) setConfirm(undefined)
    else if (kind === 'journal' && dirty) setConfirm('discard')
    else close()
  }

  function insertPrompt(prompt: string) {
    const next = body + (body && !body.endsWith('\n') ? '\n\n' : '') + prompt + '：'
    setBody(next)
    setPanel(undefined)
    requestAnimationFrame(() => {
      bodyRef.current?.focus()
      bodyRef.current?.setSelectionRange(next.length, next.length)
    })
  }

  async function save(remove = false) {
    if (saving.current || (!remove && (!title.trim() || confirm || invalidDate))) return
    saving.current = true
    setBusy(true)
    setError('')
    const values = {
      title: title.trim(),
      body,
      tags: entryTags(kind, area || undefined, card?.tags, projectId),
      ...(dateChanged || flagChanged ? { event: { ...(dateChanged ? { day } : {}), milestone } } : {}),
    }
    try {
      const result = card
        ? remove
          ? await window.sova.invoke('cards.delete', { cardId: card.id })
          : await window.sova.invoke('cards.update', { cardId: card.id, ...values })
        : await window.sova.invoke('cards.create', values)
      if (!result.ok) throw new Error()
      const state = useShell.getState()
      state.bumpCardsVersion()
      if (remove && card && state.focusedId === card.id) useShell.setState({ focusedId: undefined })
      if (!card && state.view === 'completed' && kind === 'goal') state.navigate('goals', area || undefined)
      if (capture && result.data && 'createdAt' in result.data) {
        const { id, createdAt } = result.data
        useShell.setState({
          editor: undefined,
          savedRecord: { id, day: result.data.event?.day ?? localDay(new Date(createdAt)), area: area || undefined, projectId },
        })
      } else close()
    } catch {
      saving.current = false
      setError(remove ? '删除失败，请重试。' : '保存失败，请重试。')
      setBusy(false)
    }
  }

  return (
    <Dialog.Root open disablePointerDismissal onOpenChange={(open) => { if (!open) requestClose() }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="agent-dialog-backdrop" />
        <Dialog.Popup className="entry-dialog" data-capture={capture} aria-describedby={undefined}
          initialFocus={titleRef} onKeyDown={(event) => {
            if (!capture || event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.target === titleRef.current || (event.target === bodyRef.current && (event.ctrlKey || event.metaKey))) {
              event.preventDefault()
              if (!event.repeat) void save()
            }
          }}>
          <header>
            <Dialog.Title><Icon />{capture ? '记一件事' : (card ? '编辑' : '新建') + labels[kind]}</Dialog.Title>
            {capture && <Button className="capture-date" disabled={busy} aria-label="设置发生日期"
              aria-expanded={panel === 'date'} onClick={() => setPanel(panel === 'date' ? undefined : 'date')}>
              <CalendarDays />{occurred === localDay(today) ? '今天' : occurred || '选择日期'}<ChevronDown />
            </Button>}
            <Dialog.Close className="control icon-button" aria-label="关闭编辑" disabled={busy}>
              <X />
            </Dialog.Close>
          </header>
          <input
            ref={titleRef}
            className="entry-title"
            aria-label="标题"
            placeholder={capture ? (occurred === localDay(today) ? '今天发生了什么？' : '那天发生了什么？') : kind === 'goal' ? '你想完成什么？' : '标题'}
            value={title}
            onChange={(event) => { setTitle(event.target.value); setConfirm(undefined) }}
            disabled={busy}
          />
          <textarea
            ref={bodyRef}
            aria-label="内容"
            placeholder={capture ? '补充一些细节或感受（可选）' : kind === 'goal' ? '写下具体的下一步…' : '写下想法、进展或收获…'}
            value={body}
            onChange={(event) => { setBody(event.target.value); setConfirm(undefined) }}
            disabled={busy}
          />
          {kind !== 'knowledge' && (!capture || panel === 'date' || invalidDate) &&
            <div className="event-fields">
              <label>发生日期<input type="date" className="field" aria-label="发生日期"
                value={occurred} disabled={busy} onChange={(e) => setDay(e.target.value)} /></label>
              {capture && <Button disabled={busy} onClick={() => setDay(undefined)}>回到今天</Button>}
              {card?.event?.inferred && !dateChanged && <Button disabled={busy} onClick={() => setDay(originalDay)}>
                按创建日 · 确认日期
              </Button>}
              {card && <small>创建于 {localDay(new Date(card.createdAt))}
                {isComplete(card) && ' · 已完成 ' + (card.event?.completedAt
                  ? localDay(new Date(card.event.completedAt)) : '日期未知')}
              </small>}
              {invalidDate && <span role="alert">请填写有效日期</span>}
            </div>}
          {kind !== 'knowledge' && <div className="capture-tools">
            {capture && <>
              <Button disabled={busy} aria-expanded={panel === 'details'} aria-label="分类与空间"
                title={context || '分类与空间'} onClick={() => setPanel(panel === 'details' ? undefined : 'details')}>
                <Tag /><span className="truncate">{context || '分类与空间'}</span><ChevronDown />
              </Button>
              <Button disabled={busy} aria-expanded={panel === 'prompts'}
                onClick={() => setPanel(panel === 'prompts' ? undefined : 'prompts')}>
                <Lightbulb />写作提示<ChevronDown />
              </Button>
            </>}
            <Button className="mark-event" aria-pressed={milestone} onClick={() => setMilestone(!milestone)}
              disabled={busy}><Flag fill={milestone ? 'currentColor' : 'none'} />里程碑</Button>
          </div>}
          {capture && panel === 'prompts' && <div className="capture-prompts">
            {['我试了什么', '下次想做什么'].map((prompt) => (
              <Button key={prompt} disabled={busy} onClick={() => insertPrompt(prompt)}>{prompt}</Button>
            ))}
          </div>}
          {kind !== 'knowledge' && (!capture || panel === 'details') && <div className="entry-details">
            <label className="entry-area">
              <Tag />生涯方向
              <select className="field" value={area} disabled={busy}
                onChange={(event) => setArea(event.target.value as Area | '')}>
                <option value="">未分类</option>
                {areaKeys.map((key) => <option key={key} value={key}>{areas[key]}</option>)}
              </select>
              <ChevronDown />
            </label>
            {spaces.length > 0 && (
              <label className="entry-area entry-owner">
                <Folder />所属空间
                <select className="field" aria-label="所属空间" value={projectId ?? ''} disabled={busy}
                  onChange={(event) => {
                    const id = event.target.value
                    setProject(id)
                    const space = spaces.find((item) => item.id === id)
                    if (space) setArea(space.category)
                  }}>
                  <option value="">不归入空间</option>
                  {spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}
                </select>
                <ChevronDown />
              </label>
            )}
          </div>}
          {source && (
            <Button className="source-link" disabled={busy} onClick={() => {
              close()
              void useShell.getState().jumpToAnchor({
                label: source.documentTitle,
                anchor: { ...source, exactQuote: source.exactQuote ?? source.quote ?? '' },
              }, source.highlightId, source.rects)
            }}>
              <ExternalLink />
              <span className="truncate">{source.documentTitle}</span>
              <span className="shrink-0">第 {source.page} 页</span>
            </Button>
          )}
          {error && <p className="entry-save-error" role="alert">{error}</p>}
          <footer>
            {confirm === 'discard' ? (
              <>
                <span role="alert" className="mr-auto">要放弃未保存的内容吗？</span>
                <Button autoFocus onClick={() => { setConfirm(undefined); titleRef.current?.focus() }}>继续编辑</Button>
                <Button className="danger" onClick={close}>放弃编辑</Button>
              </>
            ) : confirm === 'delete' ? (
              <>
                <span className="mr-auto">确定删除这条{labels[kind]}？{card && <Impact kind="card" id={card.id} />}</span>
                <Button disabled={busy} onClick={() => setConfirm(undefined)}>取消</Button>
                <Button disabled={busy} className="danger" onClick={() => void save(true)}>确认删除</Button>
              </>
            ) : (
              <>
                {card && (
                  <Button className="mr-auto" disabled={busy} onClick={() => setConfirm('delete')}>
                    <Trash2 />删除
                  </Button>
                )}
                <Dialog.Close className="control px-3" disabled={busy}>取消</Dialog.Close>
                <Button className="solid" disabled={busy || !title.trim() || invalidDate} onClick={() => void save()}>
                  {busy ? '保存中…' : '保存'}
                  {capture && !busy && <CornerDownLeft aria-hidden="true" />}
                </Button>
              </>
            )}
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
