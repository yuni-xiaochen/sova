import { Dialog } from '@base-ui/react/dialog'
import { Award, Link2, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { achievementTypes, evidenceKey, evidenceLimit, type Evidence } from '../../../../shared/portfolio.ts'
import { validDay } from '../../../../shared/spaces.ts'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import { areas, areaKeys, type Area } from '../workspace/entries.ts'
import { readEntry, showAchievement } from './actions.ts'
import { CopyPanel } from './CopyPanel.tsx'
import { MaterialPicker } from './MaterialPicker.tsx'
import { citation, fields, newForm, saveRequest, types, sources, type Form, type PortfolioDialog } from './model.ts'

function close() {
  useShell.setState({ portfolioDialog: undefined })
}

export function PortfolioEditor({ dialog }: { dialog: PortfolioDialog }) {
  const recordId = dialog.mode === 'new' ? dialog.recordId : undefined
  const spaces = useShell((s) => s.spaces)
  const [form, setForm] = useState<Form>(() => dialog.mode === 'new' ? newForm() : dialog.item)
  const [waiting, setWaiting] = useState(!!recordId)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [picker, setPicker] = useState<number>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const title = useRef<HTMLInputElement>(null)
  const valid = !!form.title.trim() && validDay(form.day)
  useEffect(() => {
    if (!recordId) return
    let current = true
    setFailed(false)
    setWaiting(true)
    async function prepare(id: string) {
      const existing = await window.sova.invoke('portfolio.get', { recordId: id })
      if (!current) return
      if (!existing.ok) throw new Error()
      if (existing.data) return showAchievement(existing.data.id)
      const entry = await readEntry(id)
      if (!current) return
      if (entry.kind !== 'journal') throw new Error()
      setForm(newForm(entry))
      setWaiting(false)
    }
    void prepare(recordId).catch(() => { if (current) { setFailed(true); setWaiting(false) } })
    return () => { current = false }
  }, [recordId, attempt])
  useEffect(() => {
    if (!waiting && !failed && picker === undefined) title.current?.focus()
  }, [waiting, failed, picker])

  function update(patch: Partial<Form>) {
    setForm((prev) => ({ ...prev, ...patch }))
    setError('')
    setDirty(true)
    setDiscard(false)
  }

  function requestClose() {
    if (pending.current) return
    if (picker !== undefined) setPicker(undefined)
    else if (dirty) setDiscard(!discard)
    else close()
  }

  async function save(draft: boolean) {
    if (pending.current || !valid) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await window.sova.invoke('portfolio.save', saveRequest(form, draft))
      if (!result.ok) {
        if (result.error.code === 'CONFLICT') {
          setError('成果已存在或被修改，请重新打开核对。')
          return
        }
        throw new Error()
      }
      useShell.getState().bumpCardsVersion()
      showAchievement(result.data.id)
    } catch { setError('未能保存。请检查材料和页码后重试，填写的内容已保留。') }
    finally {
      pending.current = false
      setBusy(false)
    }
  }

  function attach(value: Evidence) {
    if (picker === undefined || form.evidence.some((e, i) =>
      i !== picker && evidenceKey(e.ref) === evidenceKey(value.ref))) return false
    const evidence = [...form.evidence]
    evidence[picker] = value
    update({ evidence })
    setPicker(undefined)
    return true
  }

  const heading = picker !== undefined ? '选择材料' : dialog.mode === 'copy' ? '复制预览'
    : dialog.mode === 'edit' ? '编辑成果' : recordId ? '收为成果' : '新建成果'
  return <Dialog.Root open disablePointerDismissal onOpenChange={(open) => { if (!open) requestClose() }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="agent-dialog-backdrop" />
      <Dialog.Popup className="entry-dialog folio-dialog" aria-describedby={undefined}
        initialFocus={dialog.mode === 'copy' || waiting ? undefined : title}>
        <header>
          <Dialog.Title><Award />{heading}</Dialog.Title>
          <Button aria-label="关闭窗口" className="icon-button" onClick={requestClose} disabled={busy}><X /></Button>
        </header>
        {dialog.mode === 'copy' ? <CopyPanel item={dialog.item} close={close} only={dialog.only} /> :
          waiting ? <div className="folio-inner"><div className="skeleton" aria-label="正在读取原记录" /></div> :
          failed ? <p className="folio-inner" role="alert">无法读取原记录。<Button onClick={() => setAttempt(attempt + 1)}>重试</Button></p> :
          picker !== undefined ? <MaterialPicker old={form.evidence[picker]} cancel={() => setPicker(undefined)} attach={attach} /> :
          <>
            <div className="folio-inner">
              <fieldset disabled={busy}>
                <input className="entry-title" ref={title} value={form.title} maxLength={160} placeholder="给这项成果起个名字"
                  aria-label="成果标题" onChange={(e) => update({ title: e.target.value })} />
                <div className="folio-basics">
                  <label>发生日期<input type="date" className="field" value={form.day}
                    onChange={(e) => update({ day: e.target.value })} /></label>
                  <label>成果类型<select className="field" value={form.type}
                    onChange={(e) => update({ type: e.target.value as Form['type'] })}>
                    {achievementTypes.map((key) => <option key={key} value={key}>{types[key]}</option>)}
                  </select></label>
                  <label>生涯方向<select className="field" value={form.area ?? ''}
                    onChange={(e) => update({ area: e.target.value as Area || undefined })}>
                    <option value="">未分类</option>
                    {areaKeys.map((key) => <option key={key} value={key}>{areas[key]}</option>)}
                  </select></label>
                  <label>所属空间<select className="field" value={form.spaceId ?? ''} onChange={(e) => {
                    const space = spaces.find((s) => s.id === e.target.value)
                    update({ spaceId: space?.id, area: space?.category ?? form.area })
                  }}>
                    <option value="">不归入空间</option>
                    {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select></label>
                </div>
                {!validDay(form.day) && <p role="alert">请填写有效的发生日期。</p>}
                <div className="folio-notes">
                  {fields.map(([key, label, hint]) => <label key={key}>{label}
                    <textarea className="field" rows={3} placeholder={hint} maxLength={16000} value={form[key]}
                      onChange={(e) => update({ [key]: e.target.value })} /></label>)}
                </div>
                <div className="folio-attach"><strong>关联材料 · {form.evidence.length}</strong>
                  <Button disabled={form.evidence.length >= evidenceLimit} onClick={() => setPicker(form.evidence.length)}>
                    <Plus />添加材料
                  </Button></div>
                {form.evidence.map((e, i) => <div key={evidenceKey(e.ref)} className="folio-chip">
                  <Link2 /><span className="truncate" title={citation(e)}>{sources[e.ref.kind]} · {citation(e)}</span>
                  <Button onClick={() => setPicker(i)}>{e.missing ? '已失效 · 重新关联' : '替换'}</Button>
                  <Button className="icon-button" aria-label={'取消关联 ' + e.title} title="取消关联，保留原件"
                    onClick={() => update({ evidence: form.evidence.filter((_, index) => index !== i) })}><X /></Button>
                </div>)}
              </fieldset>
            </div>
            {error && <p role="alert" className="entry-save-error">{error}</p>}
            <footer>
              {discard ? <>
                <span className="mr-auto" role="alert">放弃未保存的修改？</span>
                <Button onClick={() => setDiscard(false)}>继续编辑</Button>
                <Button className="danger" onClick={close}>放弃修改</Button></> : <>
                <span className="mr-auto">仅自己可见</span>
                <Button disabled={busy} onClick={requestClose}>取消</Button>
                <Button disabled={busy || !valid} onClick={() => void save(true)}>存为草稿</Button>
                <Button className="solid" disabled={busy || !valid} onClick={() => void save(false)}>
                  {busy ? '保存中…' : '保存成果'}
                </Button></>}
            </footer>
          </>}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}
