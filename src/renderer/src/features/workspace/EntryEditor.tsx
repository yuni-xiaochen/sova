import { Dialog } from '@base-ui/react/dialog'
import { ChevronDown, ExternalLink, Folder, Layers, NotebookPen, Tag, Target, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import { areaKeys, areas, entryTags, type Area, type Editor } from './entries.ts'

const labels = { goal: '目标', journal: '成长记录', knowledge: '知识卡片' }
const icons = { goal: Target, journal: NotebookPen, knowledge: Layers }

export function EntryEditor({ editor }: { editor: Editor }) {
  const { card, kind, template } = editor
  const Icon = icons[kind]
  const spaces = useShell((s) => s.spaces)
  const [projectId, setProject] = useState(editor.projectId)
  const [area, setArea] = useState<Area | ''>(editor.area ?? '')
  const [title, setTitle] = useState(card?.title ?? '')
  const [body, setBody] = useState(card?.body ?? template ?? '')
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const source = card?.source

  function close() {
    useShell.setState({ editor: undefined })
  }

  async function save(remove = false) {
    if (busy || (!remove && !title.trim())) return
    setBusy(true)
    setError('')
    const values = {
      title: title.trim(),
      body,
      tags: entryTags(kind, area || undefined, card?.tags, projectId),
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
      if (!card && state.view === 'completed' && kind === 'goal') state.navigate('goals', area || undefined)
      if (!card && state.day && kind === 'journal') state.navigate('journal', area || undefined)
      close()
    } catch {
      setError(remove ? '删除失败，请重试。' : '保存失败，请重试。')
      setBusy(false)
    }
  }

  return (
    <Dialog.Root open disablePointerDismissal onOpenChange={(open) => { if (!open && !busy) close() }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="agent-dialog-backdrop" />
        <Dialog.Popup className="entry-dialog" aria-describedby={undefined}>
          <header>
            <Dialog.Title><Icon />{card ? '编辑' : '新建'}{labels[kind]}</Dialog.Title>
            <Dialog.Close className="control icon-button" aria-label="关闭编辑" disabled={busy}>
              <X />
            </Dialog.Close>
          </header>
          <input
            autoFocus
            className="entry-title"
            aria-label="标题"
            placeholder={kind === 'goal' ? '你想完成什么？' : '标题'}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            disabled={busy}
          />
          <textarea
            aria-label="内容"
            placeholder={kind === 'goal' ? '写下具体的下一步…' : '写下想法、进展或收获…'}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            disabled={busy}
          />
          {kind !== 'knowledge' && (
            <label className="entry-area">
              <Tag />生涯方向
              <select className="field" value={area} disabled={busy}
                onChange={(event) => setArea(event.target.value as Area | '')}>
                <option value="">未分类</option>
                {areaKeys.map((key) => <option key={key} value={key}>{areas[key]}</option>)}
              </select>
              <ChevronDown />
            </label>
          )}
          {kind !== 'knowledge' && spaces.length > 0 && (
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
          {error && <p role="alert">{error}</p>}
          <footer>
            {confirm ? (
              <>
                <span className="mr-auto">确定删除这条{labels[kind]}？</span>
                <Button disabled={busy} onClick={() => setConfirm(false)}>取消</Button>
                <Button disabled={busy} className="danger" onClick={() => void save(true)}>确认删除</Button>
              </>
            ) : (
              <>
                {card && (
                  <Button className="mr-auto" disabled={busy} onClick={() => setConfirm(true)}>
                    <Trash2 />删除
                  </Button>
                )}
                <Dialog.Close className="control px-3" disabled={busy}>取消</Dialog.Close>
                <Button className="solid" disabled={busy || !title.trim()} onClick={() => void save()}>
                  {busy ? '保存中…' : '保存'}
                </Button>
              </>
            )}
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
