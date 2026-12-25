import { Monitor, Moon, Sun } from 'lucide-react'
import { IconButton } from '../../components/ui/Button.tsx'
import { Owl } from '../../components/ui/Owl.tsx'
import { SidebarLibrary } from '../library/SidebarLibrary.tsx'
import { changeTheme, useShell } from './store.ts'

function ThemePicker() {
  const theme = useShell((s) => s.theme)
  const choices = [
    ['system', '跟随系统', Monitor],
    ['light', '浅色', Sun],
    ['dark', '深色', Moon],
  ] as const
  return (
    <footer className="toolbar gap-2">
      <span className="sidebar-detail mr-auto text-secondary">外观</span>
      <div role="group" aria-label="主题" className="theme-picker flex">
        {choices.map(([mode, label, Icon]) => (
          <IconButton
            label={label}
            key={mode}
            aria-pressed={theme === mode}
            onClick={() => changeTheme(mode)}
          >
            <Icon />
          </IconButton>
        ))}
      </div>
    </footer>
  )
}

function Library() {
  return <SidebarLibrary />
}

export function SidebarPane() {
  return (
    <>
      <header className="toolbar gap-2">
        <Owl />
        <strong className="brand">sova</strong>
      </header>
      <nav data-library-scroll className="min-h-0 flex-1 overflow-auto p-3">
        <Library />
      </nav>
      <ThemePicker />
    </>
  )
}
