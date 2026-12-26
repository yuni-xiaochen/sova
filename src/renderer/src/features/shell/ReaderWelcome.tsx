import { FileUp, Loader2, PanelLeft, PanelRight, Plus } from 'lucide-react'
import { Button } from '../../components/ui/Button.tsx'
import { ReadingOwl } from '../../components/ui/ReadingOwl.tsx'
import { importPdf } from '../library/actions.ts'
import { useShell } from './store.ts'

export function ReaderWelcome({ toggleLeft }: { toggleLeft: () => void }) {
  const spaceId = useShell((s) => s.spaceId)
  const importing = useShell((s) => s.importing)
  const creating = useShell((s) => s.spaceFormOpen)
  const collapsed = useShell((s) => s.sidebarCollapsed)
  const modifier = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'
  const ActionIcon = !spaceId ? Plus : importing ? Loader2 : FileUp

  function start() {
    if (collapsed) toggleLeft()
    if (spaceId) void importPdf(spaceId)
    else useShell.setState({ spaceFormOpen: true })
  }

  return (
    <div className="reader-welcome">
      <div className="welcome-content">
        <ReadingOwl />
        <h2>{spaceId ? '从一份 PDF 开始阅读' : '欢迎来到 sova'}</h2>
        <p>
          {spaceId
            ? '打开本地 PDF，选中文字即可提问或保存知识卡片。'
            : '创建资料空间，导入讲义、论文或简历。'}
        </p>
        <Button
          className="primary welcome-action"
          onClick={start}
          disabled={spaceId ? importing : creating && !collapsed}
          aria-busy={importing}
        >
          <ActionIcon className={importing ? 'spin' : undefined} />
          {!spaceId ? '创建第一个空间' : importing ? '正在导入…' : '导入第一份 PDF'}
        </Button>
      </div>
      <div className="welcome-keys">
        <span><PanelLeft />资料库<kbd>{modifier}</kbd><kbd>B</kbd></span>
        <span><PanelRight />伴读面板<kbd>{modifier}</kbd><kbd>Shift</kbd><kbd>B</kbd></span>
      </div>
    </div>
  )
}
