import { Dialog } from '@base-ui/react/dialog'
import { Cpu, Keyboard, Palette, X } from 'lucide-react'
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

function Options<T extends string>({ label, options, value, onChange }: {
  label: string
  options: Record<T, string>
  value: T
  onChange: (key: T) => void
}) {
  return (
    <div className="settings-options" role="group" aria-label={label}>
      {(Object.keys(options) as T[]).map((key) => (
        <Button key={key} aria-pressed={value === key} onClick={() => onChange(key)}>
          {options[key]}
        </Button>
      ))}
    </div>
  )
}

function Appearance() {
  const theme = useShell((s) => s.theme)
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
        <h3>主题</h3>
        <div className="settings-rows">
          <div>
            <span>颜色模式</span>
            <Options label="颜色模式" options={themes} value={theme} onChange={(mode) => void changeTheme(mode)} />
          </div>
        </div>
        {themeError && <p role="alert">主题设置失败，请重试。</p>}
      </section>
      <section>
        <h3>文字</h3>
        <div className="settings-rows">
          <div>
            <span>界面字号</span>
            <Options label="界面字号" options={sizes} value={size} onChange={resize} />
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
