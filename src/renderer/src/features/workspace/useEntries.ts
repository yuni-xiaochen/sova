import { useEffect, useMemo, useState } from 'react'
import type { KnowledgeCard } from '../../../../shared/index.ts'
import { useShell } from '../shell/store.ts'
import { mapEntries } from './entries.ts'

export function useEntries() {
  const version = useShell((s) => s.cardsVersion)
  const spaces = useShell((s) => s.view === 'reader' ? undefined : s.spaces)
  const docs = useShell((s) => s.view === 'reader' ? undefined : s.documents)
  const reading = useShell((s) => s.view === 'reader')
  const [cards, setCards] = useState<KnowledgeCard[]>()
  const [failed, setFailed] = useState(false)
  const retry = useShell((s) => s.bumpCardsVersion)

  useEffect(() => {
    if (reading) return
    let current = true
    setFailed(false)
    window.sova.invoke('cards.list', {}).then((result) => {
      if (!current) return
      if (result.ok && Array.isArray(result.data)) setCards(result.data)
      else setFailed(true)
    }).catch(() => {
      if (current) setFailed(true)
    })
    return () => { current = false }
  }, [version, reading])

  const entries = useMemo(() => spaces && docs ? mapEntries(cards ?? [], spaces, docs) : [],
    [cards, spaces, docs])
  return { entries, failed, loading: !cards && !failed, retry }
}
