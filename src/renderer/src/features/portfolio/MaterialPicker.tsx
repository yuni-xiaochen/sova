import { ArrowLeft, Check, ChevronRight, FileText, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { portfolioPageSize, publicLink, type Evidence, type Material, type MaterialKind } from '../../../../shared/portfolio.ts'
import { Button } from '../../components/ui/Button.tsx'
import { sources } from './model.ts'

interface Props {
  old?: Evidence
  attach: (value: Evidence) => boolean
  cancel: () => void
}

export function MaterialPicker({ old, attach, cancel }: Props) {
  const [kind, setKind] = useState<MaterialKind | 'link'>(old?.ref.kind ?? 'pdf')
  const [items, setItems] = useState<Material[]>()
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [url, setUrl] = useState(old?.ref.kind === 'link' ? old.ref.url : '')
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState<Material>()
  const [page, setPage] = useState('')
  const [retry, setRetry] = useState(0)
  const [duplicate, setDuplicate] = useState(false)
  const validPage = !page || (/^[1-9]\d*$/.test(page) && Number(page) <= (selected?.pages ?? 0))
  const link = url.trim()
  const linkValid = publicLink(link) && URL.canParse(link)
  useEffect(() => {
    if (kind === 'link') return
    let current = true
    setFailed(false)
    setItems(undefined)
    const timer = window.setTimeout(() => {
      window.sova.invoke('portfolio.materials', { kind, query, offset }).then((result) => {
        if (!current) return
        if (result.ok) setItems(result.data)
        else setFailed(true)
      }).catch(() => { if (current) setFailed(true) })
    }, query ? 180 : 0)
    return () => { current = false; window.clearTimeout(timer) }
  }, [kind, query, offset, retry])

  function reset(start = 0) {
    setDuplicate(false)
    setOffset(start)
    setItems(undefined)
    setSelected(undefined)
    setPage('')
  }
  function add() {
    if (kind === 'link') {
      if (linkValid) setDuplicate(!attach({ ref: { kind, url: link }, title: link, missing: false }))
    } else if (selected && validPage) {
      const ref = kind === 'pdf' && page ? { kind, id: selected.id, page: Number(page) } : { kind, id: selected.id }
      setDuplicate(!attach({ ref, title: selected.title, missing: false }))
    }
  }

  return <>
    <div className="folio-inner">
      <div className="folio-tabs">
        {(Object.keys(sources) as (keyof typeof sources)[]).map((key) => <Button key={key} aria-pressed={kind === key}
          onClick={() => { if (key !== kind) { reset(); setKind(key); setQuery('') } }}>{sources[key]}</Button>)}
      </div>
      {kind === 'link' ? <>
        <input aria-label="作品链接" type="url" className="field" value={url} maxLength={2048}
          placeholder="https://…" onChange={(e) => { setUrl(e.target.value); setDuplicate(false) }} />
        <p className="folio-hint">只保存链接文字，不下载内容。请使用不含登录信息或密钥的公开链接。</p>
        {link && !linkValid && <p role="alert">请填写有效的公开 HTTP 或 HTTPS 链接。</p>}
      </> : <>
        <label className="workspace-search"><Search />
          <input autoFocus type="search" value={query} aria-label="搜索材料" placeholder="搜索已有材料的标题"
            maxLength={200} onChange={(e) => { reset(); setQuery(e.target.value) }} />
        </label>
        <div className="folio-options" key={kind + query + offset}>
          {failed ? <p role="alert">无法读取材料。<Button onClick={() => setRetry(retry + 1)}>重试</Button></p>
            : !items ? <div className="skeleton" aria-label="正在读取材料" />
            : !items.length ? <p>{query ? '没有匹配的材料' : kind === 'pdf' ? '还没有 PDF。可先保存草稿，再到资料阅读导入。' : '暂无可关联的内容'}</p>
            : items.slice(0, portfolioPageSize).map((item) => <Button key={item.id} title={item.title}
              aria-pressed={selected?.id === item.id} onClick={() => { setSelected(item); setPage(''); setDuplicate(false) }}>
              <FileText /><span className="truncate">{item.title}</span>
              <small>{item.pages ? item.pages + ' 页' : item.day}</small>
              {selected?.id === item.id && <Check />}
            </Button>)}
        </div>
        {!!items && (items.length > portfolioPageSize || offset > 0) && <div className="entry-pages">
          <Button disabled={!offset} onClick={() => reset(offset - portfolioPageSize)}>上一页</Button>
          <Button disabled={items.length <= portfolioPageSize} onClick={() => reset(offset + portfolioPageSize)}>下一页<ChevronRight /></Button>
        </div>}
        {kind === 'pdf' && selected && <div className="folio-pdf-page">
          <label>原文页码<input className="field" aria-label="原文页码" inputMode="numeric" value={page}
            placeholder="整份 PDF" onChange={(e) => { setPage(e.target.value); setDuplicate(false) }} /></label>
          {!validPage && <span role="alert">请输入 1 到 {selected.pages} 之间的整数</span>}
        </div>}
      </>}
      {duplicate && <p role="alert">已经关联了这份材料。</p>}
    </div>
    <footer><Button className="mr-auto" onClick={cancel}><ArrowLeft />返回编辑</Button>
      <Button className="solid" disabled={kind === 'link' ? !linkValid : !selected || !validPage} onClick={add}>
        {old ? '确认替换' : '确认关联'}
      </Button></footer>
  </>
}
