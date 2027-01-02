import { Copy } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Achievement } from '../../../../shared/portfolio.ts'
import { Button } from '../../components/ui/Button.tsx'
import { copyOptions, preview } from './model.ts'

export function CopyPanel({ item, close, only }: { item: Achievement; close: () => void; only?: string }) {
  const options = useMemo(() => copyOptions(item), [item])
  const [selected, setSelected] = useState(() => new Set(only ? [only] : ['title', 'work', 'contribution', 'outcome']))
  const [state, setState] = useState<'ready' | 'busy' | 'done' | 'error'>('ready')
  const content = preview(options, selected)
  async function copy() {
    setState('busy')
    try {
      await navigator.clipboard.writeText(content)
      setState('done')
    } catch { setState('error') }
  }
  return <>
    <div className="folio-inner">
      <p className="folio-hint">仅复制勾选的内容。材料只引用标题、页码或链接，请核对下方预览。</p>
      <div className="folio-checks">
        {options.map((row) => <label key={row.key}>
          <input type="checkbox" disabled={!row.text || state === 'busy'} checked={!!row.text && selected.has(row.key)}
            onChange={(e) => {
              const next = new Set(selected)
              if (e.target.checked) next.add(row.key)
              else next.delete(row.key)
              setSelected(next)
              setState('ready')
            }} />
          <span className="truncate">{row.label}{row.key.includes(':') && ' · ' + row.text}</span>
        </label>)}
      </div>
      {options.some((row) => row.filtered) && <p className="folio-hint">已排除疑似含本机路径或密钥的行。</p>}
      <div role="region" aria-label="复制内容" className="folio-preview">{content || '请选择要复制的内容'}</div>
      {state === 'error' && <p role="alert">剪贴板不可用，可手动选择上方文字复制。</p>}
    </div>
    <footer>
      {state === 'done' && <span className="mr-auto" role="status">已复制</span>}
      <Button onClick={close}>关闭</Button>
      <Button className="solid" onClick={() => void copy()} disabled={!content || state === 'busy'}><Copy />复制所选</Button>
    </footer>
  </>
}
