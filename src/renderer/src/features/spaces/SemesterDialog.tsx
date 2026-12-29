import { Dialog } from '@base-ui/react/dialog'
import { CalendarDays, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { validDay, type Semester } from '../../../../shared/spaces.ts'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import { organize, useOrganizer } from './organizer.ts'

function close() {
  if (!useOrganizer.getState().pending) useOrganizer.setState({ dialog: undefined, error: undefined })
}

export function SemesterDialog() {
  const target = useOrganizer((s) => s.dialog)
  return target ? <Manager spaceId={target === 'terms' ? undefined : target.spaceId} /> : null
}

const empty = { id: '', name: '', startsOn: '', endsOn: '' }

function Manager({ spaceId }: { spaceId?: string }) {
  const space = useShell((s) => s.spaces.find((item) => item.id === spaceId))
  const { semesters, links } = useOrganizer((s) => s.data)
  const busy = useOrganizer((s) => s.pending > 0)
  const [error, setError] = useState('')
  const [ids, setIds] = useState(() => links.filter((l) => l.spaceId === spaceId).map((l) => l.semesterId))
  const [form, setForm] = useState<Semester | undefined>(semesters.length ? undefined : empty)
  const [deleting, setDeleting] = useState<Semester>()

  function back() {
    setForm(undefined)
    setDeleting(undefined)
    setError('')
  }

  async function submit() {
    if (busy) return
    setError('')
    if (form) {
      if (!form.name.trim()) return setError('请填写学期名称')
      if (!validDay(form.startsOn) || !validDay(form.endsOn)) return setError('请填写完整的起止日期')
      if (form.endsOn < form.startsOn) return setError('结束日期不能早于开始日期')
      const saved = await organize({ ...form, name: form.name.trim(), action: 'saveSemester', id: form.id || undefined })
      if (!saved) return setError('学期保存失败，请重试')
      if (spaceId && !form.id) {
        const created = useOrganizer.getState().data.semesters.find((s) => !semesters.some((old) => old.id === s.id))
        if (created) setIds([...ids, created.id])
      }
      back()
    } else if (deleting) {
      if (!await organize({ action: 'deleteSemester', semesterId: deleting.id })) return setError('删除失败，请重试')
      back()
    } else if (spaceId) {
      if (!await organize({ action: 'assign', spaceId, semesterIds: ids })) return setError('归属未保存，请重试')
      close()
    } else close()
  }

  const dismiss = () => (form || deleting) && semesters.length ? back() : close()
  return (
    <Dialog.Root open disablePointerDismissal onOpenChange={(open) => { if (!open && !busy) dismiss() }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="agent-dialog-backdrop" />
        <Dialog.Popup className="entry-dialog semester-dialog" aria-describedby={undefined}>
          <header>
            <Dialog.Title><CalendarDays />
              {form ? (form.id ? '编辑学期' : '新建学期') : deleting ? '删除学期' : space ? '设置学期' : '管理学期'}
            </Dialog.Title>
            <Button className="icon-button" aria-label="关闭学期设置" disabled={busy} onClick={close}><X /></Button>
          </header>
          {form ? (
            <div className="term-form" onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
              if ((e.target as HTMLInputElement).type === 'text') { e.preventDefault(); void submit() }
            }}>
              <label>学期名称<input autoFocus className="field" maxLength={40} placeholder="例如，大二春季学期"
                disabled={busy} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
              <label>开始日期<input type="date" className="field" value={form.startsOn} disabled={busy}
                onChange={(e) => setForm({ ...form, startsOn: e.target.value })} /></label>
              <label>结束日期<input type="date" className="field" value={form.endsOn} disabled={busy}
                onChange={(e) => setForm({ ...form, endsOn: e.target.value })} /></label>
            </div>
          ) : deleting ? (
            <p>删除「{deleting.name}」会解除与 {links.filter((l) => l.semesterId === deleting.id).length} 个空间的关联。
              空间、文档和记录都会保留。</p>
          ) : <>
            <p>{space ? '「' + space.name + '」可以跨多个学期。取消全部勾选后，空间会移到未归档。'
              : '自动模式按今天的日期选择学期。假期或多个学期重叠时会显示全部空间。'}</p>
            {space?.semester && <p>原学期备注「{space.semester}」，请核对日期后选择。</p>}
            {semesters.map((term) => {
              const title = <span><strong>{term.name}</strong><small>{term.startsOn} 至 {term.endsOn}</small></span>
              return space ? (
                <label className="term-item" key={term.id}>
                  <input type="checkbox" disabled={busy} checked={ids.includes(term.id)} onChange={(e) =>
                    setIds(e.target.checked ? [...ids, term.id] : ids.filter((id) => id !== term.id))} />
                  {title}
                </label>
              ) : (
                <div className="term-item" key={term.id}>
                  {title}
                  <Button disabled={busy} aria-label={'编辑 ' + term.name} onClick={() => setForm(term)}><Pencil /></Button>
                  <Button disabled={busy} aria-label={'删除 ' + term.name} onClick={() => setDeleting(term)}><Trash2 /></Button>
                </div>
              )
            })}
            <Button className="term-add" disabled={busy} onClick={() => setForm(empty)}><Plus />新建学期</Button>
          </>}
          {error && <p role="alert">{error}</p>}
          <footer>
            {(form || deleting || space) && <Button disabled={busy} onClick={dismiss}>取消</Button>}
            <Button className={deleting ? 'danger' : 'solid'} disabled={busy} onClick={() => void submit()}>
              {busy ? '保存中…' : form ? '保存学期' : deleting ? '确认删除' : space ? '保存归属' : '完成'}
            </Button>
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
