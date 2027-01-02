import {
  ArrowLeft, ArrowUpRight, Award, BookOpen, ChevronDown, ChevronRight, Copy, FileText, FolderOpen, Layers,
  Link2, LockKeyhole, Newspaper, Pencil, Plus, RefreshCw, Trash2, Trophy, X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { achievementTypes, evidenceKey, portfolioPageSize, type Achievement, type Material,
  type PortfolioPage as Page } from '../../../../shared/portfolio.ts'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import { useOrganizer } from '../spaces/organizer.ts'
import { areas, areaKeys } from '../workspace/entries.ts'
import { Sketch } from '../workspace/Sketch.tsx'
import { collect, openSource, showAchievement, type Current } from './actions.ts'
import { citation, fields, filterQuery, sources, types, type PortfolioFilter } from './model.ts'

const icons = { project: Layers, competition: Trophy, paper: Newspaper, practice: BookOpen, award: Award, other: FolderOpen }
const none: PortfolioFilter = {}

function Loading({ label = '正在加载成果' }: { label?: string }) {
  return <div className="library-loading" role="status" aria-label={label}>
    <div className="skeleton" /><div className="skeleton" /><div className="skeleton" />
  </div>
}

function Failure({ retry }: { retry: () => void }) {
  return <p role="alert">暂时无法读取。<Button onClick={retry}><RefreshCw />重试</Button></p>
}

function Filters() {
  const filter = useShell((s) => s.portfolioFilter ?? none)
  const spaces = useShell((s) => s.spaces)
  const semesters = useOrganizer((s) => s.data.semesters)
  function update(portfolioFilter: PortfolioFilter) {
    useShell.setState({ portfolioFilter, listPage: 0, scrollTop: 0 })
  }
  function picker(key: keyof PortfolioFilter, label: string, options: ReactNode) {
    return <label className="folio-picker">
      <select className="field" aria-label={label} value={filter[key] ?? ''}
        onChange={(e) => update({ ...filter, [key]: e.target.value || undefined })}>
        <option value="">{label}</option>{options}
      </select><ChevronDown />
    </label>
  }
  return <div className="folio-filters">
    {!!semesters.length && picker('semesterId', '全部学期',
      semesters.map((s) => <option key={s.id} value={s.id}>{s.name}</option>))}
    {picker('area', '全部方向', areaKeys.map((k) => <option key={k} value={k}>{areas[k]}</option>))}
    {picker('type', '全部类型', achievementTypes.map((k) => <option key={k} value={k}>{types[k]}</option>))}
    {!!spaces.length && picker('spaceId', '全部空间',
      spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>))}
    {Object.values(filter).some(Boolean) && <Button aria-label="清除筛选" title="清除筛选" onClick={() => update({})}><X /></Button>}
  </div>
}

function Collection() {
  const filter = useShell((s) => s.portfolioFilter ?? none)
  const page = useShell((s) => s.listPage)
  const version = useShell((s) => s.cardsVersion)
  const spaces = useShell((s) => s.spaces)
  const semesters = useOrganizer((s) => s.data.semesters)
  const { from, to, type, area, spaceId } = filterQuery(filter, semesters)
  const query = useMemo(() => ({ from, to, type, area, spaceId, offset: page * portfolioPageSize }),
    [from, to, type, area, spaceId, page])
  const [data, setData] = useState<Page>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const filtered = Object.values(filter).some(Boolean)
  useEffect(() => {
    let current = true
    setData(undefined)
    setFailed(false)
    window.sova.invoke('portfolio.list', query).then((result) => {
      if (!current) return
      if (!result.ok) setFailed(true)
      else if (!result.data.items.length && page > 0) useShell.setState({ listPage: page - 1 })
      else setData(result.data)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [query, version, attempt, page])
  return <>
    <header className="folio-heading">
      <h1>成果库</h1>
      <Button className="solid" onClick={() => collect()}><Plus />新建成果</Button>
    </header>
    <Filters />
    {failed ? <Failure retry={() => setAttempt(attempt + 1)} /> : !data ? <Loading /> :
      !data.total ? <div className="folio-empty">
        <Sketch kind="book" />
        <h2>{filtered ? '没有符合条件的成果' : '把一次经历整理成作品'}</h2>
        {filtered ? <Button onClick={() => useShell.setState({ portfolioFilter: undefined, listPage: 0 })}>重置筛选</Button> : <>
          <p>从一条记录开始，写下你的贡献，附上原始材料。<br />没有奖项也可以先存为草稿。</p>
          <Button onClick={() => useShell.getState().navigate('journal')}>查看成长时间线<ArrowUpRight /></Button>
        </>}
      </div> : <>
        <div className="folio-caption"><span>最近更新</span><span>{data.total} 项成果</span></div>
        {data.items.map((item) => {
          const Icon = icons[item.type]
          const group = spaces.find((s) => s.id === item.spaceId)?.name
          return <button className="control folio-row" key={item.id} title={item.title} onClick={() => showAchievement(item.id)}>
            <span className="folio-symbol"><Icon /></span>
            <span className="folio-name">
              <strong className="truncate">{item.title}</strong>
              <small className="truncate">{[types[item.type], group, item.area && areas[item.area]].filter(Boolean).join(' · ')}</small>
            </span>
            {item.draft && <span className="folio-draft">草稿</span>}
            <span className="folio-count"><Link2 />{item.count}</span>
            <time dateTime={item.day}>{item.day.replaceAll('-', '/')}</time><ChevronRight />
          </button>
        })}
        {data.total > portfolioPageSize && <div className="entry-pages">
          <Button disabled={!page} onClick={() => useShell.setState({ listPage: page - 1 })}>上一页</Button>
          {page + 1} / {Math.ceil(data.total / portfolioPageSize)}
          <Button disabled={(page + 1) * portfolioPageSize >= data.total}
            onClick={() => useShell.setState({ listPage: page + 1 })}>下一页</Button>
        </div>}
      </>}
  </>
}

function Edit({ item, children }: { item: Achievement; children: ReactNode }) {
  return <Button onClick={() => useShell.setState({ portfolioDialog: { mode: 'edit', item } })}>{children}</Button>
}

function Materials({ item }: { item: Achievement }) {
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  return <section className="context-block folio-materials">
    <header><strong>关联材料 · {item.count}</strong><Edit item={item}>管理</Edit></header>
    {!item.count && <p>可关联已有 PDF、知识卡片、成长记录或作品链接。</p>}
    {item.evidence.map((e) => {
      const Icon = e.ref.kind === 'link' ? Link2 : e.ref.kind === 'pdf' ? FileText : e.ref.kind === 'card' ? Layers : BookOpen
      const detail = e.ref.kind === 'link' ? '预览并复制链接' : sources[e.ref.kind] +
        (e.ref.kind === 'pdf' && e.ref.page ? ' · 第 ' + e.ref.page + ' 页' : '')
      return <Button key={evidenceKey(e.ref)} className="folio-source" disabled={busy}
        data-missing={e.missing} title={citation(e)} onClick={async () => {
          if (e.missing) return useShell.setState({ portfolioDialog: { mode: 'edit', item } })
          if (e.ref.kind === 'link') return useShell.setState({
            portfolioDialog: { mode: 'copy', item, only: evidenceKey(e.ref) },
          })
          setNotice('')
          setBusy(true)
          try {
            await openSource(e)
          } catch { setNotice('操作未完成，请重试或检查关联。') }
          finally { setBusy(false) }
        }}>
        <Icon /><span className="folio-name"><strong className="truncate">{e.title}</strong>
          <small>{e.missing ? '材料已失效 · 重新关联' : detail}</small></span><ArrowUpRight />
      </Button>
    })}
    {notice && <p role="status">{notice}</p>}
  </section>
}

function Detail({ item }: { item: Achievement }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const space = useShell((s) => s.spaces.find((v) => v.id === item.spaceId))
  const inline = useShell((s) => s.inspectorCollapsed || s.assistantOpen)
  async function remove() {
    setBusy(true)
    setError(false)
    try {
      const result = await window.sova.invoke('portfolio.delete', { id: item.id, revision: item.revision })
      if (!result.ok) throw new Error()
      showAchievement()
    } catch { setError(true) }
    finally { setBusy(false) }
  }
  return <>
    <div className="folio-actions">
      <Button onClick={() => showAchievement()}><ArrowLeft />全部成果</Button>
      <Edit item={item}><Pencil />编辑</Edit>
      <Button className="solid" onClick={() => useShell.setState({ portfolioDialog: { mode: 'copy', item } })}>
        <Copy />复制预览
      </Button>
    </div>
    <article className="folio-story">
      <div className="folio-kicker">{[types[item.type], space?.name, item.area && areas[item.area], item.day].filter(Boolean).join(' · ')}
        {item.draft && <span className="folio-draft">草稿</span>}</div>
      <h1>{item.title}</h1>
      {fields.map(([key, label]) => <section key={key}><h2>{label}</h2>
        {item[key].trim() ? <p>{item[key]}</p> : <span>尚未填写</span>}</section>)}
    </article>
    {inline && <Materials item={item} />}
    <div className="folio-remove">
      {confirm ? <><p>仅删除这项成果，原记录和材料会保留。</p>
        <Button disabled={busy} onClick={() => setConfirm(false)}>取消</Button>
        <Button disabled={busy} className="danger" onClick={() => void remove()}>确认删除</Button></>
        : <Button onClick={() => setConfirm(true)}><Trash2 />删除成果</Button>}
      {error && <p role="alert">删除失败，请重新打开成果后再试。</p>}
    </div>
  </>
}

function Recent() {
  const [items, setItems] = useState<Material[]>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const version = useShell((s) => s.cardsVersion)
  useEffect(() => {
    let current = true
    setFailed(false)
    window.sova.invoke('portfolio.materials', { kind: 'record', query: '' }).then((r) => {
      if (!current) return
      if (r.ok) setItems(r.data.slice(0, 5))
      else setFailed(true)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [version, attempt])
  return <section className="context-block folio-materials">
    <header><strong>从记录整理</strong></header>
    {failed ? <Failure retry={() => setAttempt(attempt + 1)} /> : !items ? <Loading label="正在加载最近记录" /> :
      items.length ? items.map((r) => <Button className="folio-source" key={r.id} onClick={() => collect(r.id)}>
        <BookOpen /><span className="folio-name"><strong className="truncate">{r.title}</strong><small>{r.day}</small></span>
        <ArrowUpRight /></Button>) : <p>写下第一条成长记录后，可以在这里把它整理为成果。</p>}
    <Button className="context-add" onClick={() => useShell.getState().navigate('journal')}>成长时间线<ChevronRight /></Button>
  </section>
}

export function PortfolioAside({ current }: { current: Current }) {
  return <div className="context-pane">
    {!current.id ? <Recent /> : current.item ? <Materials item={current.item} /> : current.failed ?
      <Failure retry={current.retry} /> : <Loading />}
    <p className="folio-privacy"><LockKeyhole />仅保存在本机，助手无法检索成果。</p>
  </div>
}

export function PortfolioPage({ current }: { current: Current }) {
  const scroll = useRef<HTMLElement>(null)
  const page = useShell((s) => s.listPage)
  useEffect(() => { scroll.current?.scrollTo?.(0, 0) }, [current.id, page])
  return <section className="workspace-scroll" ref={scroll}>
    <div className="workspace-page folio-page">
      {!current.id ? <Collection /> : current.failed ? <>
        <Button onClick={() => showAchievement()}><ArrowLeft />全部成果</Button><Failure retry={current.retry} />
      </> : current.item ? <Detail key={current.id} item={current.item} /> : <Loading />}
    </div>
  </section>
}
