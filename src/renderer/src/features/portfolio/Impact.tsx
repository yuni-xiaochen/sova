import { useEffect, useState } from 'react'
import type { ImpactQuery } from '../../../../shared/portfolio.ts'

export function Impact({ kind, id }: ImpactQuery) {
  const [count, setCount] = useState<number>()
  useEffect(() => {
    let current = true
    window.sova.invoke('portfolio.impact', { kind, id }).then((result) => {
      if (current && result.ok && typeof result.data === 'number') setCount(result.data)
    }).catch(() => {})
    return () => { current = false }
  }, [kind, id])
  if (count === 0) return null
  return <span className="folio-impact" role="status">
    {count === undefined ? '相关成果中的材料引用会失效。' : count + ' 项成果引用了这些材料，删除后需重新关联。'}
  </span>
}
