import { useEffect, useMemo, useState } from 'react'
import type { HomeSnapshot, KnowledgeCard } from '../../../../shared/index.ts'
import { useShell } from '../shell/store.ts'
import { useToday } from './ContextPane.tsx'
import { localDay, mapEntries } from './entries.ts'

export function useEntries() {
  const version = useShell((s) => s.cardsVersion)
  const spaces = useShell((s) => s.view === 'reader' ? undefined : s.spaces)
  const docs = useShell((s) => s.view === 'reader' ? undefined : s.documents)
  const day = useShell((s) => s.day)
  const view = useShell((s) => s.view)
  const today = localDay(useToday())
  const scope = view === 'portfolio' || view === 'reader' || (view === 'journal' && !day) ? 'none'
    : view === 'today' ? 'home/' + today : day ?? 'all'
  const [snapshot, setSnapshot] = useState<{
    scope: string
    cards: KnowledgeCard[]
    home?: HomeSnapshot
  }>()
  const [failure, setFailure] = useState<string>()
  const retry = useShell((s) => s.bumpCardsVersion)

  useEffect(() => {
    let current = true
    setFailure(undefined)
    setSnapshot((old) => old?.scope === scope ? old : undefined)
    if (scope === 'none') return
    async function load() {
      if (scope.startsWith('home/')) {
        const result = await window.sova.invoke('cards.home', { day: scope.slice(5) })
        if (!result.ok) throw new Error()
        if (current) setSnapshot({ scope, cards: result.data.cards, home: result.data })
      } else {
        const result = await window.sova.invoke('cards.list', scope === 'all' ? {} : { day: scope })
        if (!result.ok) throw new Error()
        if (current) setSnapshot({ scope, cards: result.data })
      }
    }
    void load().catch(() => { if (current) setFailure(scope) })
    return () => { current = false }
  }, [version, scope])

  const data = snapshot?.scope === scope ? snapshot : undefined
  const entries = useMemo(() => spaces && docs ? mapEntries(data?.cards ?? [], spaces, docs) : [],
    [data, spaces, docs])
  const failed = failure === scope
  return { entries, home: data?.home, failed, loading: scope !== 'none' && !data && !failed, retry }
}
