import { Dialog } from '@base-ui/react/dialog'
import { Check, Cpu, Keyboard, Palette, X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { changeTheme, useShell } from './store.ts'

const sections = {
  appearance: { icon: Palette, title: '外观', hint: '调整工作台的配色和字号。更改立即生效。' },
  models: { icon: Cpu, title: '模型设置', hint: '选择智能助手使用的模型服务。API Key 保存在本地安全存储中。' },
  keyboard: { icon: Keyboard, title: '快捷键', hint: '在工作台和阅读视图中快速切换。' },
}

type Page = keyof typeof sections
const themes = { system: '跟随系统', light: '浅色', dark: '深色' }
const sizes = { normal: '标准', large: '较大', larger: '特大' }
type Size = keyof typeof sizes
const sizeKey = 'sova:display-size'

export function restoreSize() {
  try {
    const size = localStorage.getItem(sizeKey)
    if (size === 'large' || size === 'larger') document.documentElement.dataset.size = size
  } catch {
    // Storage is optional for display preferences.
  }
}

function ThemeSample({ mode }: { mode: 'light' | 'dark' }) {
  return (
    <svg data-theme={mode} viewBox="0 0 172 88" fill="var(--bg-sidebar)" aria-hidden="true">
      <path d="M0 0H172V88H0Z" />
      <g fill="var(--text-faint)">
        <circle cx="10" cy="9" r="2" /><circle cx="17" cy="9" r="2" /><circle cx="24" cy="9" r="2" />
      </g>
      <rect x="6" y="19" width="36" height="9" rx="3" fill="var(--bg-selected)" />
      <g fill="var(--bg-app)" stroke="var(--border-subtle)">
        <rect x="48" y="18" width="78" height="64" rx="5" />
        <rect x="131" y="18" width="35" height="30" rx="5" fill="var(--bg-inspector)" />
        <rect x="131" y="53" width="35" height="29" rx="5" fill="var(--bg-inspector)" />
      </g>
      <path stroke="var(--text-faint)" strokeLinecap="round" strokeWidth="2.5"
        d="M11 24H30M11 35H34M11 45H26M11 55H32M59 53H96M59 62H108M59 71H90M139 61H157M139 68H150" opacity=".55" />
      <path stroke="var(--text-primary)" strokeLinecap="round" strokeWidth="4" d="M60 31H76" />
      <g fill="var(--accent)">
        <rect x="58" y="38" width="17" height="5" rx="2" />
        <circle cx="150" cy="33" r="4" />
      </g>
      <circle cx="108" cy="32" r="8" fill="var(--campus-sun)" />
      <path d="M87 42H117M90 40V34H99V26H104V34H114V40" fill="none" stroke="var(--campus-ink)" />
    </svg>
  )
}

function ThemePicker() {
  const theme = useShell((s) => s.theme)
  return (
    <div className="theme-picker" role="group" aria-label="颜色模式">
      {(Object.keys(themes) as (keyof typeof themes)[]).map((mode) => (
        <Button key={mode} aria-pressed={mode === theme} onClick={() => void changeTheme(mode)}>
          <span className="theme-preview">
            {mode !== 'dark' && <ThemeSample mode="light" />}
            {mode !== 'light' && <ThemeSample mode="dark" />}
          </span>
          <span className="theme-label">
            {themes[mode]}
            {mode === theme && <Check aria-hidden="true" />}
          </span>
        </Button>
      ))}
    </div>
  )
}

function Appearance() {
  const themeError = useShell((s) => s.themeError)
  const [size, setSize] = useState<Size>(() => (document.documentElement.dataset.size as Size) || 'normal')
  const [failed, setFailed] = useState(false)
  function resize(next: Size) {
    document.documentElement.dataset.size = next
    setSize(next)
    try {
      localStorage.setItem(sizeKey, next)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }
  return (
    <>
      <section>
        <h3>颜色模式</h3>
        <ThemePicker />
        {themeError && <p role="alert">主题设置失败，请重试。</p>}
      </section>
      <section>
        <h3>文字</h3>
        <div className="settings-rows">
          <div>
            <span>界面字号</span>
            <div className="settings-options" role="group" aria-label="界面字号">
              {(Object.keys(sizes) as Size[]).map((key) => (
                <Button key={key} aria-pressed={key === size} onClick={() => resize(key)}>{sizes[key]}</Button>
              ))}
            </div>
          </div>
          <div className="type-preview">
            <span>正文预览</span>
            <p>整理本周的进展，写下下一个目标。</p>
          </div>
        </div>
        {failed && <p role="alert">无法保存字号，本次更改仅在当前窗口生效。</p>}
      </section>
    </>
  )
}

function Shortcuts() {
  const mod = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'
  return (
    <section>
      <h3>工作台</h3>
      <div className="settings-rows">
        {[
          ['搜索工作区', mod + ' K'],
          ['记一件事', mod + ' N'],
          ['后退 / 前进', 'Alt ← / →'],
          ['展开或折叠左栏', mod + ' B'],
          ['展开或折叠右栏', mod + ' Shift B'],
          ['关闭对话框', 'Esc'],
        ].map(([label, shortcut]) => (
          <div key={label}><span>{label}</span><kbd>{shortcut}</kbd></div>
        ))}
      </div>
    </section>
  )
}

export function SettingsLayout({ children, busy }: { children: React.ReactNode; busy: boolean }) {
  const page = useShell((s) => s.settingsPage)
  const { title, hint } = sections[page]
  return (
    <Dialog.Popup className="agent-dialog settings-dialog">
      <nav aria-label="设置导航">
        <h2>设置</h2>
        {(Object.keys(sections) as Page[]).map((key) => {
          const { title, icon: Icon } = sections[key]
          return (
            <Button key={key} aria-pressed={page === key} disabled={busy}
              onClick={() => useShell.setState({ settingsPage: key })}>
              <Icon />{title}
            </Button>
          )
        })}
      </nav>
      <div className="settings-scroll" key={page}>
        <div className="settings-content">
          <header>
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Description>{hint}</Dialog.Description>
          </header>
          {page === 'models' ? children : page === 'appearance' ? <Appearance /> : <Shortcuts />}
        </div>
      </div>
      <Dialog.Close className="control icon-button" aria-label={'关闭' + (page === 'models' ? title : '设置')}>
        <X />
      </Dialog.Close>
    </Dialog.Popup>
  )
}
