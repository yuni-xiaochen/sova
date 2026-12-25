import { create } from 'zustand'
import type { CourseSpace, StudyDocument, ThemeMode } from '../../../../shared/index.ts'

export interface LibraryNotice {
  message: string
  locate?: { spaceId: string; documentId: string }
}

interface ShellState {
  theme: ThemeMode
  resolvedTheme: 'light' | 'dark'
  themeError: boolean
  sidebarCollapsed: boolean
  inspectorCollapsed: boolean
  tab: 'tutor' | 'cards'
  status: 'loading' | 'ready' | 'error'
  spaces: CourseSpace[]
  documents: StudyDocument[]
  spaceId?: string
  documentId?: string
  importing: boolean
  notice?: LibraryNotice
  actionError?: string
  selectionVersion: number
  mutationVersion: number
}

export const useShell = create<ShellState>(() => ({
  theme: 'system',
  resolvedTheme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  themeError: false,
  sidebarCollapsed: false,
  inspectorCollapsed: false,
  tab: 'tutor',
  status: 'loading',
  spaces: [],
  documents: [],
  importing: false,
  selectionVersion: 0,
  mutationVersion: 0,
}))

export function selectedDocument(state: ShellState) {
  return state.documents.find((doc) => doc.id === state.documentId)
}

function applyTheme(theme: ThemeMode, saved = false) {
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  const resolvedTheme = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
  document.documentElement.dataset.theme = resolvedTheme
  // A passive refresh after disk recovery must not dismiss a failed save.
  useShell.setState({ theme, resolvedTheme, themeError: !saved && useShell.getState().themeError })
}

// A notification during a write must read after that write has settled.
let pendingTheme = Promise.resolve()
export function changeTheme(theme?: ThemeMode) {
  pendingTheme = pendingTheme
    .then(async () => {
      const response = theme
        ? await window.sova.invoke('settings.update', { theme })
        : await window.sova.invoke('settings.get')
      if (response.ok) applyTheme(response.data.theme, theme !== undefined)
      else useShell.setState({ themeError: true })
    })
    .catch(() => {
      useShell.setState({ themeError: true })
    })
  return pendingTheme
}

export function watchTheme() {
  const scheme = window.matchMedia('(prefers-color-scheme: dark)')
  function resolveSystem() {
    if (useShell.getState().theme === 'system') applyTheme('system')
  }
  const refresh = () => void changeTheme()
  scheme.addEventListener('change', resolveSystem)
  window.addEventListener('sova:menu-theme', refresh)
  refresh()
  return () => {
    scheme.removeEventListener('change', resolveSystem)
    window.removeEventListener('sova:menu-theme', refresh)
  }
}
