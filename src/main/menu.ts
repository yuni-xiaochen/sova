import { Menu } from 'electron'
import type { ThemeMode } from '../shared/ipc.ts'

export function installMenu(selectTheme: (theme: ThemeMode) => void) {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'sova', submenu: [{ role: 'quit', label: '退出' }] },
      {
        label: '主题',
        submenu: [
          { label: '跟随系统', click: () => selectTheme('system') },
          { label: '浅色', click: () => selectTheme('light') },
          { label: '深色', click: () => selectTheme('dark') },
        ],
      },
    ]),
  )
}
